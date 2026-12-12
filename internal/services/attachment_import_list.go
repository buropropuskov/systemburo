package services

import (
	"net/http"
	"slices"
	"strings"

	"systemburo/internal/models"

	"github.com/labstack/echo/v5"
	"github.com/xuri/excelize/v2"
)

// Разметка дополнительной таблицы ТМЦ не задаёт колонки сотрудников или машин.
// Для самого ввоза и вывоза item.* — собственный список.
func selectImportList(rows, original [][]string, t *models.AttachmentTemplate, attachmentType string) ([]importListRow, error) {
	if t.ListStartRow < 1 {
		return nil, nil
	}
	mappings := t.Mappings
	itemsStart := 0
	if attachmentType != "items" {
		mappings = make([]models.AttachmentTemplateMapping, 0, len(t.Mappings))
		for _, m := range t.Mappings {
			if !strings.HasPrefix(m.FieldPath, "item.") {
				mappings = append(mappings, m)
			}
		}
		if t.ItemsMaxListRows > 0 {
			itemsStart = itemsSectionStart(t.Mappings)
			if itemsStart == 0 {
				itemsStart = t.ItemsListStartRow
			}
		}
	}
	end, shift, err := importListEnd(rows, original, t.ListEndRow, itemsStart)
	if err != nil {
		return nil, err
	}
	cols := listDataColumns(mappings)
	// При печати insertRepeatedHeaders дублирует целиком строку над списком.
	// Одного совпавшего названия для пропуска записи недостаточно.
	var header []string
	if t.ListStartRow > 1 && t.ListStartRow-2 < len(original) {
		candidate := original[t.ListStartRow-2]
		if len(importMarkerColumns(candidate)) > 1 {
			header = candidate
		}
	}
	// Одиночная редакция ПД может попасть в колонку наименования между
	// списком и подписями. В расширенном бланке она сдвинута вместе с ними.
	revisions := make(map[int]int)
	for _, m := range mappings {
		if m.IsListField || m.FieldPath != blankSubmissionRevisionField {
			continue
		}
		col, row, err := excelize.CellNameToCoordinates(m.CellRef)
		if err == nil && row > t.ListEndRow && t.ListEndRow > 0 {
			revisions[row+shift] = col
		}
	}
	var list []importListRow
	for number := t.ListStartRow; number <= end; number++ {
		row := rows[number-1]
		if header != nil && slices.Equal(row, header) {
			continue
		}
		if col := revisions[number]; col != 0 {
			value := cellAt(row, col)
			if value == missingSubmissionRevision || strings.HasPrefix(value, submissionRevisionPrefix) {
				row = slices.Clone(row)
				row[col-1] = ""
			}
		}
		if rowHasListData(row, cols) {
			list = append(list, importListRow{number: number, cells: row})
		}
	}
	return list, nil
}

func importMarkerColumns(row []string) []int {
	var marker []int
	for col, value := range row {
		if strings.TrimSpace(value) != "" {
			marker = append(marker, col+1)
		}
	}
	return marker
}

// ListEndRow — конец заготовки, а не предел ввода. Первая непустая строка
// эталона за ней (подпись, пояснение или шапка следующей таблицы) отделяет
// продолжение списка от остального бланка. При вставке строк она сдвигается.
func importListEnd(rows, original [][]string, end, itemsStart int) (int, int, error) {
	if end < 1 || len(rows) <= end {
		return len(rows), 0, nil
	}
	limit := len(original)
	if itemsStart > end {
		limit = min(limit, itemsStart-1)
	}
	for i := end; i < limit; i++ {
		marker := importMarkerColumns(original[i])
		if len(marker) == 0 {
			continue
		}
		for j := end; j < len(rows); j++ {
			if matchesImportMarker(rows[j], original[i], marker) {
				return j, j - i, nil
			}
		}
		// В копии без служебной строки нельзя отличить добавленные данные
		// от подписей или имущества. Не возвращаем неполный успешный импорт.
		return 0, 0, echo.NewHTTPError(http.StatusBadRequest,
			"Не найден конец списка. Скачайте бланк заново и добавляйте строки перед подписями или следующей таблицей")
	}
	if itemsStart > end {
		return min(len(rows), itemsStart-1), 0, nil
	}
	return len(rows), 0, nil
}

func matchesImportMarker(row, original []string, marker []int) bool {
	for _, col := range marker {
		if cellAt(row, col) != cellAt(original, col) {
			return false
		}
	}
	return true
}
