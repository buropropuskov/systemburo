package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"strings"
	"time"

	"systemburo/internal/models"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// SessionPolicyKey не входит в knownKeys. Обновление возможно только после проверки всех сроков.
const SessionPolicyKey = "auth.session_policy"

func validateSessionPolicy(p models.SessionPolicy) error {
	if p.SessionHours <= 0 || p.WarningMinutes <= 0 || p.IdleMinutes <= 0 || p.GraceMinutes <= 0 {
		return errors.New("Все сроки сеанса должны быть положительными целыми числами")
	}
	// Сначала ограничиваем часы, затем вычитаем сроки из остатка в минутах.
	// Так переполнение невозможно даже при максимальном int в каждом поле.
	const maxMinutes = int(math.MaxInt64 / time.Minute)
	if p.SessionHours > maxMinutes/60 || p.IdleMinutes > maxMinutes-p.SessionHours*60 ||
		p.GraceMinutes > maxMinutes-p.SessionHours*60-p.IdleMinutes {
		return errors.New("Суммарная длительность сеанса и ожидания слишком велика")
	}
	if p.WarningMinutes >= p.SessionHours*60 {
		return errors.New("Предупреждение должно появляться раньше окончания сеанса")
	}
	return nil
}

// DecodeSessionPolicy применяет одинаковые правила к запросу и сохранённому документу.
func DecodeSessionPolicy(r io.Reader) (models.SessionPolicy, error) {
	var p models.SessionPolicy
	decoder := json.NewDecoder(r)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&p) != nil || decoder.Decode(new(json.RawMessage)) != io.EOF {
		return models.SessionPolicy{}, errors.New("Укажите настройки сеанса одним объектом с целыми значениями")
	}
	if err := validateSessionPolicy(p); err != nil {
		return models.SessionPolicy{}, err
	}
	return p, nil
}

func ReadSessionPolicy(ctx context.Context, db *gorm.DB) (models.SessionPolicy, error) {
	var row models.SystemSetting
	result := db.WithContext(ctx).Select("value").Where("key = ?", SessionPolicyKey).Limit(1).Find(&row)
	if result.Error != nil {
		return models.SessionPolicy{}, fmt.Errorf("read session policy: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return models.DefaultSessionPolicy(), nil
	}
	return DecodeSessionPolicy(strings.NewReader(row.Value))
}

func SaveSessionPolicy(ctx context.Context, db *gorm.DB, p models.SessionPolicy) error {
	if err := validateSessionPolicy(p); err != nil {
		return err
	}
	data, err := json.Marshal(p)
	if err != nil {
		return err
	}
	row := models.SystemSetting{Key: SessionPolicyKey, Type: "json", Value: string(data)}
	return db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "key"}},
		DoUpdates: clause.AssignmentColumns([]string{"value", "type"}),
	}).Create(&row).Error
}
