package services

import (
	"context"
	"errors"
	"fmt"

	"systemburo/internal/apperr"
	"systemburo/internal/models"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// OnboardingService управляет per-user прогрессом онбординг-туров.
// Хранит версию КАЖДОГО тура, которую юзер прошёл (нет строки = не проходил), чтобы
// при подъёме версии шагов одного тура показать заново только его, не сбрасывая
// остальные, и чтобы прогресс не терялся при смене браузера.
type OnboardingService struct {
	db *gorm.DB
}

// NewOnboardingService конструирует сервис.
func NewOnboardingService(db *gorm.DB) *OnboardingService {
	return &OnboardingService{db: db}
}

// unknownTourError - единый отказ по неизвестному ключу тура для всех входов.
func unknownTourError(tour string) error {
	return apperr.Validation(fmt.Sprintf("неизвестный тур %q", tour))
}

// GetCompleted возвращает версию и номер сброса каждого тура из одного снимка
// прогресса. До первого показа и после сброса версия равна nil. Отдельно
// перечисляются туры, пройденные до конца.
func (s *OnboardingService) GetCompleted(ctx context.Context, userID int) (map[string]*int, []string, map[string]int64, error) {
	var exists int64
	if err := s.db.WithContext(ctx).
		Model(&models.User{}).
		Where("id = ?", userID).
		Count(&exists).Error; err != nil {
		return nil, nil, nil, fmt.Errorf("failed to check user %d for onboarding progress: %w", userID, err)
	}
	if exists == 0 {
		return nil, nil, nil, apperr.NotFound(fmt.Sprintf("пользователь %d не найден", userID))
	}

	var rows []models.UserOnboardingProgress
	if err := s.db.WithContext(ctx).
		Where("user_id = ?", userID).
		Find(&rows).Error; err != nil {
		return nil, nil, nil, fmt.Errorf("failed to get onboarding progress for user %d: %w", userID, err)
	}

	finished := make([]string, 0, len(rows))
	completed := make(map[string]*int, len(models.TourKeys))
	generations := make(map[string]int64, len(models.TourKeys))
	for _, key := range models.TourKeys {
		completed[key] = nil
		generations[key] = 0
	}
	for _, row := range rows {
		// Тур, выведенный из обращения, остаётся строкой в БД, но в ответе его быть
		// не должно: состав ключей задаёт TourKeys, а не содержимое таблицы.
		if _, known := completed[row.TourKey]; !known {
			continue
		}
		generations[row.TourKey] = row.ResetGeneration
		if row.CompletedVersion == 0 {
			continue
		}
		version := row.CompletedVersion
		completed[row.TourKey] = &version
		if row.Finished {
			finished = append(finished, row.TourKey)
		}
	}
	return completed, finished, generations, nil
}

// SetCompleted сохраняет отметку только для текущего номера сброса. До следующего
// сброса повторный просмотр не понижает версию и не снимает отметку «Пройден».
func (s *OnboardingService) SetCompleted(ctx context.Context, userID int, tour string, version int, finished bool, resetGeneration int64) error {
	if !models.IsValidTourKey(tour) {
		return unknownTourError(tour)
	}
	if version < 1 {
		return apperr.Validation("версия тура должна быть не меньше 1")
	}

	if resetGeneration < 0 {
		return apperr.Validation("номер сброса не может быть отрицательным")
	}

	// Только до первого сброса строки может не быть. Проверяем номер в самой
	// записи: при конкурирующем сбросе PostgreSQL проверит условие под блокировкой.
	db := s.db.WithContext(ctx)
	var result *gorm.DB
	if resetGeneration == 0 {
		result = db.Exec(`
			INSERT INTO user_onboarding_progress (user_id, tour_key, completed_version, finished, completed_at)
			VALUES (?, ?, ?, ?, NOW())
			ON CONFLICT (user_id, tour_key) DO UPDATE
			SET completed_version = GREATEST(user_onboarding_progress.completed_version, EXCLUDED.completed_version),
			    finished = user_onboarding_progress.finished OR EXCLUDED.finished,
			    completed_at = EXCLUDED.completed_at
			WHERE user_onboarding_progress.reset_generation = 0`, userID, tour, version, finished)
	} else {
		result = db.Exec(`
			UPDATE user_onboarding_progress
			SET completed_version = GREATEST(completed_version, ?),
			    finished = finished OR ?,
			    completed_at = NOW()
			WHERE user_id = ? AND tour_key = ? AND reset_generation = ?`, version, finished, userID, tour, resetGeneration)
	}
	if result.Error != nil {
		return fmt.Errorf("failed to set onboarding tour %q for user %d: %w", tour, userID, result.Error)
	}
	if result.RowsAffected == 0 {
		return apperr.Conflict("Статус обучения изменился. Обновите список курсов.")
	}
	return nil
}

// ResetByUsername сбрасывает прохождение туров пользователя по username: пустой tour
// снимает ВСЕ туры, иначе только указанный. Админ-действие: после сброса у юзера
// снова сработает автозапуск. Сброс уже непройденного тура - не ошибка.
func (s *OnboardingService) ResetByUsername(ctx context.Context, username, tour string) error {
	if tour != "" && !models.IsValidTourKey(tour) {
		return unknownTourError(tour)
	}

	var user models.User
	if err := s.db.WithContext(ctx).
		Select("id").
		Where("username = ?", username).
		First(&user).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return apperr.NotFound(fmt.Sprintf("пользователь %q не найден", username))
		}
		return fmt.Errorf("failed to load user %q for onboarding reset: %w", username, err)
	}

	keys := models.TourKeys
	if tour != "" {
		keys = []string{tour}
	}
	// Одна операция на весь набор. Создаём строку даже для ещё не начатого
	// курса, чтобы первая отложенная отметка не могла отменить сброс.
	rows := make([]models.UserOnboardingProgress, 0, len(keys))
	for _, key := range keys {
		rows = append(rows, models.UserOnboardingProgress{UserID: user.ID, TourKey: key, ResetGeneration: 1})
	}
	if err := s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "user_id"}, {Name: "tour_key"}},
		DoUpdates: clause.Assignments(map[string]any{
			"reset_generation":  gorm.Expr("user_onboarding_progress.reset_generation + 1"),
			"completed_version": 0,
			"finished":          false,
			"completed_at":      nil,
		}),
	}).Create(&rows).Error; err != nil {
		return fmt.Errorf("failed to reset onboarding for user %q: %w", username, err)
	}
	return nil
}
