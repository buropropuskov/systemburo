package handlers

import (
	"strconv"

	"systemburo/internal/export"
	"systemburo/internal/services"
)

// selectionWorkbook получает только выбранные и доступные вложения.
// Повтор строки одного вложения не должен увеличивать ни реестр, ни итог.
func selectionWorkbook(rows []services.ApplicationSelectionRow, withStats bool) ([]byte, error) {
	details := export.Table{
		Title: "Вложения",
		Headers: []string{
			"№ заявки", "Дата подачи", "Организация", "Тип вложения",
			"Название вложения", "Наименование работ", "Добавлено вручную",
		},
		Rows: make([][]string, 0, len(rows)),
	}
	seen := make(map[int]bool, len(rows))
	var stats selectionWorkbookStats
	for _, row := range rows {
		if seen[row.AttachmentID] {
			continue
		}
		seen[row.AttachmentID] = true
		manual := "Нет"
		if row.Review {
			manual = "Да"
		}
		details.Rows = append(details.Rows, []string{
			row.ApplicationNumber, formatOptionalTime(&row.SentAt), row.Organization, row.TypeName,
			row.AttachmentName, row.WorkName, manual,
		})
		if withStats {
			stats.add(row)
		}
	}
	tables := []export.Table{details}
	if withStats {
		tables = append(tables, stats.table())
	}
	return export.ToXLSXMulti(tables)
}

// Как на экране, в колонках типов считаются вложения, а в «Заявках» — уникальные заявки.
type selectionWorkbookStats struct {
	organizations []string
	groups        map[string]*selectionWorkbookCounts
	types         []int
	typeNames     map[int]string
	total         selectionWorkbookCounts
}

type selectionWorkbookCounts struct {
	organization string
	applications map[int]bool
	byType       map[int]int
	attachments  int
}

func (s *selectionWorkbookStats) add(row services.ApplicationSelectionRow) {
	if s.groups == nil {
		s.groups = make(map[string]*selectionWorkbookCounts)
		s.typeNames = make(map[int]string)
	}
	if _, ok := s.typeNames[row.TypeID]; !ok {
		s.types = append(s.types, row.TypeID)
		s.typeNames[row.TypeID] = row.TypeName
	}
	key := row.OrganizationKey
	if key == "" {
		key = row.Organization
	}
	if s.groups[key] == nil {
		s.organizations = append(s.organizations, key)
		s.groups[key] = &selectionWorkbookCounts{organization: row.Organization}
	}
	for _, counts := range []*selectionWorkbookCounts{s.groups[key], &s.total} {
		if counts.applications == nil {
			counts.applications = make(map[int]bool)
			counts.byType = make(map[int]int)
		}
		counts.applications[row.ApplicationID] = true
		counts.byType[row.TypeID]++
		counts.attachments++
	}
}

func (s *selectionWorkbookStats) table() export.Table {
	table := export.Table{Title: "Статистика", Headers: []string{"Организация", "Заявки"}}
	for _, id := range s.types {
		table.Headers = append(table.Headers, s.typeNames[id])
	}
	table.Headers = append(table.Headers, "Вложения")
	appendCounts := func(name string, counts *selectionWorkbookCounts) {
		row := []string{name, strconv.Itoa(len(counts.applications))}
		for _, id := range s.types {
			row = append(row, strconv.Itoa(counts.byType[id]))
		}
		table.Rows = append(table.Rows, append(row, strconv.Itoa(counts.attachments)))
	}
	for _, key := range s.organizations {
		group := s.groups[key]
		appendCounts(group.organization, group)
	}
	appendCounts("Всего", &s.total)
	return table
}
