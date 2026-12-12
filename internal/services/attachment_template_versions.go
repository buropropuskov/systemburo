package services

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"systemburo/internal/models"

	"github.com/labstack/echo/v5"
	"github.com/xuri/excelize/v2"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Порядок полей в общей ячейке задаёт порядок их добавления.
func orderTemplateMappings(db *gorm.DB) *gorm.DB { return db.Order("id ASC") }

// Ограничения редактора относятся к разметке нового бланка, не к числу
// сотрудников, машин и ТМЦ в заявке.
const (
	templateEditorRows = 10000
	templateEditorCols = 256
)

func (s *attachmentTemplateService) SaveVersion(ctx context.Context, uaID int, file *multipart.FileHeader, req models.TemplateVersionRequest, userID int) (*models.AttachmentTemplate, error) {
	if req.Activate && (req.ExpectedActiveID == nil || *req.ExpectedActiveID < 0) {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Укажите активную версию на момент открытия редактора")
	}
	t, data, kind, err := s.buildTemplateVersion(s.db.WithContext(ctx), uaID, file, req)
	if err != nil {
		return nil, err
	}
	t.UploadedByUserID = &userID
	if req.Activate {
		if err := validateTemplateGeneration(t, data, kind); err != nil {
			return nil, err
		}
	}
	return s.storeTemplateVersion(ctx, &t, data, req.ExpectedActiveID)
}

// Сборка для предпросмотра и сохранения одинакова. Копируем байты, а не
// пересохраняем книгу через Excelize: в ней могут быть стили и параметры печати.
func (s *attachmentTemplateService) buildTemplateVersion(db *gorm.DB, uaID int, file *multipart.FileHeader, req models.TemplateVersionRequest) (models.AttachmentTemplate, []byte, string, error) {
	var t models.AttachmentTemplate
	if uaID < 1 || req.SourceID < 0 || (file != nil) == (req.SourceID > 0) {
		return t, nil, "", echo.NewHTTPError(http.StatusBadRequest, "Выберите один источник: файл или сохранённую версию")
	}
	var ua models.UniqueAttachment
	if err := db.First(&ua, uaID).Error; err != nil {
		return t, nil, "", templateReadError(err, "Тип вложения не найден")
	}
	fields, err := templateVersionFields(db, uaID)
	if err != nil {
		return t, nil, "", err
	}
	t = models.AttachmentTemplate{
		UniqueAttachmentID: uaID,
		IsActive:           req.Activate,
		IsDraft:            !req.Activate,
		ListStartRow:       req.ListStartRow,
		ListEndRow:         req.ListEndRow,
		MaxListRows:        req.MaxListRows,
		ItemsMaxListRows:   req.ItemsMaxListRows,
		ConcatSeparator:    &req.ConcatSeparator,
	}
	if err := configureTemplateMappings(&t, req.Mappings, fields, ua.AttachmentType); err != nil {
		return t, nil, "", err
	}
	var data []byte
	if file != nil {
		t.OriginalFileName = file.Filename
		data, err = readTemplate(file, s.maxFileSize)
	} else {
		var source models.AttachmentTemplate
		if err := db.Where("unique_attachment_id = ?", uaID).First(&source, req.SourceID).Error; err != nil {
			return t, nil, "", templateReadError(err, "Версия бланка не найдена")
		}
		t.OriginalFileName = source.OriginalFileName
		data, err = s.readSavedTemplate(source.FilePath)
	}
	if err != nil {
		return t, nil, "", err
	}
	if utf8.RuneCountInString(t.OriginalFileName) > 255 {
		return t, nil, "", echo.NewHTTPError(http.StatusBadRequest, "Имя файла длиннее 255 символов")
	}
	if err := checkTemplateWorkbook(data); err != nil {
		return t, nil, "", err
	}
	return t, data, ua.AttachmentType, nil
}

func templateReadError(err error, missing string) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return echo.NewHTTPError(http.StatusNotFound, missing)
	}
	return echo.NewHTTPError(http.StatusInternalServerError, "Не удалось получить настройки бланка").Wrap(err)
}

func templateVersionFields(db *gorm.DB, uaID int) (map[string]bool, error) {
	fields := make(map[string]bool)
	for _, group := range BuiltinTemplateFields() {
		for _, field := range group.Fields {
			fields[field.Path] = field.IsList
		}
	}
	var ids []int
	if err := db.Model(&models.AttachmentCustomField{}).
		Where("unique_attachment_id = ? AND is_active = ?", uaID, true).Pluck("id", &ids).Error; err != nil {
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Не удалось получить дополнительные поля").Wrap(err)
	}
	for _, id := range ids {
		fields[fmt.Sprintf("custom.%d", id)] = false
	}
	return fields, nil
}

func configureTemplateMappings(t *models.AttachmentTemplate, inputs []models.MappingInput, fields map[string]bool, kind string) error {
	prefix := ListFieldPrefix(kind)
	// Без явно заданного диапазона первая строка остаётся обычной шапкой.
	noList := t.ListStartRow == 0 && t.ListEndRow == 0 && t.MaxListRows == 0
	if prefix == "" || !noList && (t.ListStartRow < 1 || t.ListEndRow < t.ListStartRow || t.ListEndRow > templateEditorRows) {
		return echo.NewHTTPError(http.StatusBadRequest, "Укажите диапазон списка от 1 до 10 000")
	}
	length := t.ListEndRow - t.ListStartRow + 1
	if t.MaxListRows == 0 && !noList {
		t.MaxListRows = length
	}
	if !noList && (t.MaxListRows < 1 || t.MaxListRows > length) || t.ItemsMaxListRows < 0 || t.ItemsMaxListRows > templateEditorRows {
		return echo.NewHTTPError(http.StatusBadRequest, "Проверьте число строк в таблицах бланка")
	}
	if t.ConcatSeparator != nil && (utf8.RuneCountInString(*t.ConcatSeparator) > 20 || strings.ContainsRune(*t.ConcatSeparator, 0)) {
		return echo.NewHTTPError(http.StatusBadRequest, "Разделитель должен содержать не более 20 символов")
	}
	if inputs == nil || (t.IsActive && len(inputs) == 0) {
		return echo.NewHTTPError(http.StatusBadRequest, "Проверьте привязки полей бланка")
	}

	seen := make(map[[2]string]bool)
	for _, m := range inputs {
		list, ok := fields[m.FieldPath]
		if !ok || list != m.IsListField {
			return echo.NewHTTPError(http.StatusBadRequest, "Неизвестное поле или неверный тип привязки")
		}
		ref := strings.ToUpper(strings.TrimSpace(m.CellRef))
		col, row, err := excelize.CellNameToCoordinates(ref)
		if err != nil || col < 1 || col > templateEditorCols || row < 1 || row > templateEditorRows {
			return echo.NewHTTPError(http.StatusBadRequest, "Укажите адрес ячейки от A1 до IV10000")
		}
		canonical, err := excelize.CoordinatesToCellName(col, row)
		key := [2]string{ref, m.FieldPath}
		if err != nil || canonical != ref || seen[key] {
			return echo.NewHTTPError(http.StatusBadRequest, "Некорректный адрес или повторная привязка поля")
		}
		seen[key] = true
		if list && !strings.HasPrefix(m.FieldPath, prefix) && !strings.HasPrefix(m.FieldPath, "item.") {
			return echo.NewHTTPError(http.StatusBadRequest, "Поле списка относится к другому типу вложения")
		}
		t.Mappings = append(t.Mappings, models.AttachmentTemplateMapping{
			CellRef: ref, FieldPath: m.FieldPath, IsListField: list,
		})
	}
	if t.ItemsMaxListRows > 0 {
		start := itemsSectionStart(t.Mappings)
		end := start + t.ItemsMaxListRows - 1
		if prefix == "item." || start == 0 || end > templateEditorRows {
			return echo.NewHTTPError(http.StatusBadRequest, "Проверьте привязки и границы второй таблицы ТМЦ")
		}
		if rangesOverlap(t.ListStartRow, t.ListEndRow, start, end) {
			return echo.NewHTTPError(http.StatusBadRequest, "Таблица ТМЦ накладывается на строки списка")
		}
		t.ItemsListStartRow, t.ItemsListEndRow = start, end
	}
	return checkTemplateColumns(t, prefix)
}

// В таблице генератор повторяет обычное поле по всему столбцу, а списочное
// заполняет построчно. Совмещать можно только обычные поля одной ячейки.
func checkTemplateColumns(t *models.AttachmentTemplate, prefix string) error {
	occupied := make(map[[2]int]models.AttachmentTemplateMapping)
	for _, m := range t.Mappings {
		col, row, err := excelize.CellNameToCoordinates(m.CellRef)
		if err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "Некорректный адрес ячейки")
		}
		main := row >= t.ListStartRow && row <= t.ListEndRow
		items := row >= t.ItemsListStartRow && row <= t.ItemsListEndRow
		inList := main
		if !strings.HasPrefix(m.FieldPath, prefix) {
			inList = items
		}
		if m.IsListField && !inList {
			return echo.NewHTTPError(http.StatusBadRequest, "Ячейка "+m.CellRef+" вне строк своего списка")
		}
		if !main && !items {
			continue
		}
		start := t.ListStartRow
		if items {
			start = t.ItemsListStartRow
		}
		key := [2]int{start, col}
		if prev, exists := occupied[key]; exists && (prev.IsListField || m.IsListField || prev.CellRef != m.CellRef) {
			return echo.NewHTTPError(http.StatusBadRequest, "Привязки в столбце ячейки "+m.CellRef+" перекрывают друг друга")
		}
		occupied[key] = m
	}
	return nil
}

func (s *attachmentTemplateService) readSavedTemplate(path string) ([]byte, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Файл бланка недоступен").Wrap(err)
	}
	data, readErr := io.ReadAll(io.LimitReader(file, s.maxFileSize+1))
	if err := errors.Join(readErr, file.Close()); err != nil {
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Не удалось прочитать бланк").Wrap(err)
	}
	if s.maxFileSize <= 0 || int64(len(data)) > s.maxFileSize {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Файл слишком большой")
	}
	return data, nil
}

func checkTemplateWorkbook(data []byte) error {
	book, err := OpenSpreadsheet(data)
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Некорректный файл XLSX")
	}
	if len(book.GetSheetList()) == 0 {
		return echo.NewHTTPError(http.StatusBadRequest, "В шаблоне XLSX нет листов").Wrap(book.Close())
	}
	if err := book.Close(); err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "Не удалось закрыть шаблон").Wrap(err)
	}
	return nil
}

// TemplateVersionGuard связывает снимок активной версии с типом вложения.
// Нулевой ExpectedActiveID означает отсутствие активного бланка.
type TemplateVersionGuard struct {
	UniqueAttachmentID int
	ExpectedActiveID   int
}

// Сериализуем смену бланка на строке типа вложения. Она существует даже
// при первой загрузке и после отключения генерации.
func lockTemplateOwner(tx *gorm.DB, uaID int, guard ...TemplateVersionGuard) (string, error) {
	if len(guard) > 1 || (len(guard) == 1 && guard[0].ExpectedActiveID < 0) {
		return "", echo.NewHTTPError(http.StatusBadRequest, "Некорректный номер активной версии")
	}
	if len(guard) == 1 && guard[0].UniqueAttachmentID != uaID {
		return "", echo.NewHTTPError(http.StatusNotFound, "Шаблон не найден")
	}
	var ua models.UniqueAttachment
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&ua, uaID).Error; err != nil {
		return "", templateReadError(err, "Тип вложения не найден")
	}
	if len(guard) == 1 {
		var current models.AttachmentTemplate
		if err := tx.Select("id").Where("unique_attachment_id = ? AND is_active = ?", uaID, true).
			Order("id").Limit(1).Find(&current).Error; err != nil {
			return "", err
		}
		if current.ID != guard[0].ExpectedActiveID {
			return "", echo.NewHTTPError(http.StatusConflict, "Рабочая версия бланка изменилась. Обновите список версий")
		}
	}
	return ua.AttachmentType, nil
}

func deactivateTemplates(tx *gorm.DB, uaID int) error {
	return tx.Model(&models.AttachmentTemplate{}).
		Where("unique_attachment_id = ? AND is_active = ?", uaID, true).
		Update("is_active", false).Error
}

// Старый Upload активирует бланк сразу, без снимка редактора. Для новой
// активации SaveVersion требует expectedID и проверяет его под блокировкой.
func (s *attachmentTemplateService) storeTemplateVersion(ctx context.Context, t *models.AttachmentTemplate, data []byte, expectedID *int) (*models.AttachmentTemplate, error) {
	dir := filepath.Join(s.uploadPath, "templates")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Не удалось создать директорию шаблонов").Wrap(err)
	}
	file, err := os.CreateTemp(dir, "*.xlsx")
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Не удалось создать файл бланка").Wrap(err)
	}
	t.FilePath = file.Name()
	_, writeErr := file.Write(data)
	if err := errors.Join(writeErr, file.Close()); err != nil {
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Не удалось сохранить файл").Wrap(errors.Join(err, os.Remove(t.FilePath)))
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		uaID := t.UniqueAttachmentID
		var guard []TemplateVersionGuard
		if t.IsActive && expectedID != nil {
			guard = append(guard, TemplateVersionGuard{UniqueAttachmentID: uaID, ExpectedActiveID: *expectedID})
		}
		if _, err := lockTemplateOwner(tx, uaID, guard...); err != nil {
			return err
		}
		if t.IsActive {
			if err := deactivateTemplates(tx, uaID); err != nil {
				return err
			}
		}
		if err := tx.Create(t).Error; err != nil {
			return err
		}
		if t.IsDraft {
			// GORM подставляет default:true даже при явном false в структуре.
			// Записываем false до коммита, не меняя активную версию.
			t.IsActive = false
			return tx.Model(&models.AttachmentTemplate{}).Where("id = ?", t.ID).UpdateColumn("is_active", false).Error
		}
		return nil
	})
	if err != nil {
		cleanupErr := os.Remove(t.FilePath)
		var requestErr *echo.HTTPError
		if errors.As(err, &requestErr) {
			if cleanupErr != nil {
				return nil, errors.Join(err, cleanupErr)
			}
			return nil, err
		}
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Не удалось сохранить версию бланка").Wrap(errors.Join(err, cleanupErr))
	}
	return t, nil
}
