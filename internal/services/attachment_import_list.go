package services

import (
	"net/http"
	"strings"

	"systemburo/internal/models"

	"github.com/labstack/echo/v5"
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
	end, err := importListEnd(rows, original, t.ListEndRow, itemsStart)
	if err != nil {
		return nil, err
	}
	cols := listDataColumns(mappings)
	var list []importListRow
	for number := t.ListStartRow; number <= end; number++ {
		if row := rows[number-1]; rowHasListData(row, cols) {
			list = append(list, importListRow{number: number, cells: row})
		}
	}
	return list, nil
}

// ListEndRow — конец заготовки, а не предел ввода. Первая непустая строка
// эталона за ней (подпись, пояснение или шапка следующей таблицы) отделяет
// продолжение списка от остального бланка. При вставке строк она сдвигается.
func importListEnd(rows, original [][]string, end, itemsStart int) (int, error) {
	if end < 1 || len(rows) <= end {
		return len(rows), nil
	}
	limit := len(original)
	if itemsStart > end {
		limit = min(limit, itemsStart-1)
	}
	for i := end; i < limit; i++ {
		var marker []int
		for col, value := range original[i] {
			if strings.TrimSpace(value) != "" {
				marker = append(marker, col+1)
			}
		}
		if len(marker) == 0 {
			continue
		}
		for j := end; j < len(rows); j++ {
			if matchesImportMarker(rows[j], original[i], marker) {
				return j, nil
			}
		}
		// В копии без служебной строки нельзя отличить добавленные данные
		// от подписей или имущества. Не возвращаем неполный успешный импорт.
		return 0, echo.NewHTTPError(http.StatusBadRequest,
			"Не найден конец списка. Скачайте бланк заново и добавляйте строки перед подписями или следующей таблицей")
	}
	if itemsStart > end {
		return min(len(rows), itemsStart-1), nil
	}
	return len(rows), nil
}

func matchesImportMarker(row, original []string, marker []int) bool {
	for _, col := range marker {
		if cellAt(row, col) != cellAt(original, col) {
			return false
		}
	}
	return true
}
