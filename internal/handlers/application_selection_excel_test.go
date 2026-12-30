package handlers

import (
	"bytes"
	"testing"
	"time"

	"systemburo/internal/services"

	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

func openSelectionWorkbook(t *testing.T, rows []services.ApplicationSelectionRow, withStats bool) *excelize.File {
	t.Helper()
	data, err := selectionWorkbook(rows, withStats)
	require.NoError(t, err)
	book, err := excelize.OpenReader(bytes.NewReader(data))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, book.Close()) })
	return book
}

func TestSelectionWorkbookCountsChosenAttachments(t *testing.T) {
	first := services.ApplicationSelectionRow{
		ApplicationID: 1, ApplicationNumber: "20261008/001", Organization: "Организация А",
		AttachmentID: 101, TypeID: 7, TypeName: "Ввоз", AttachmentName: "Ввоз 1",
	}
	second := first
	second.AttachmentID, second.AttachmentName = 102, "Ввоз 2"
	out := first
	out.AttachmentID, out.AttachmentName, out.TypeID, out.TypeName = 103, "Вывоз 1", 8, "Вывоз"
	another := out
	another.ApplicationID, another.ApplicationNumber, another.AttachmentID = 2, "20261008/002", 104
	otherOrg := first
	otherOrg.ApplicationID, otherOrg.ApplicationNumber = 3, "20261008/003"
	otherOrg.AttachmentID, otherOrg.Organization = 105, "Организация Б"

	// Два разных ввоза и вывоз в одной заявке, плюс повтор первой строки.
	book := openSelectionWorkbook(t, []services.ApplicationSelectionRow{first, second, out, another, otherOrg, first}, true)
	require.Equal(t, []string{"Вложения", "Статистика"}, book.GetSheetList())
	details, err := book.GetRows("Вложения")
	require.NoError(t, err)
	require.Len(t, details, 8)
	require.Equal(t, []string{"20261008/001", "", "Организация А", "Ввоз", "Ввоз 1", "", "Нет"}, details[3])
	require.Equal(t, []string{"20261008/001", "", "Организация А", "Ввоз", "Ввоз 2", "", "Нет"}, details[4])

	stats, err := book.GetRows("Статистика")
	require.NoError(t, err)
	require.Len(t, stats, 6)
	require.Equal(t, [][]string{
		{"Организация", "Заявки", "Ввоз", "Вывоз", "Вложения"},
		{"Организация А", "2", "2", "2", "4"},
		{"Организация Б", "1", "1", "0", "1"},
		{"Всего", "3", "3", "2", "5"},
	}, stats[2:])
}

func TestSelectionWorkbookSeparatesIdenticalNames(t *testing.T) {
	first := services.ApplicationSelectionRow{
		ApplicationID: 1, OrganizationKey: "org:10", Organization: "Организация А",
		AttachmentID: 101, TypeID: 7, TypeName: "Ввоз",
	}
	second := first
	second.ApplicationID, second.OrganizationKey = 2, "org:20"
	second.AttachmentID, second.TypeID = 102, 8
	third := first
	third.AttachmentID, third.TypeID = 103, 8
	book := openSelectionWorkbook(t, []services.ApplicationSelectionRow{first, second, third}, true)
	stats, err := book.GetRows("Статистика")
	require.NoError(t, err)
	require.Len(t, stats, 6)
	require.Equal(t, [][]string{
		{"Организация", "Заявки", "Ввоз", "Ввоз", "Вложения"},
		{"Организация А", "1", "1", "1", "2"},
		{"Организация А", "1", "0", "1", "1"},
		{"Всего", "2", "1", "2", "3"},
	}, stats[2:])
}

func TestSelectionWorkbookWithoutStats(t *testing.T) {
	book := openSelectionWorkbook(t, []services.ApplicationSelectionRow{{
		ApplicationID: 1, ApplicationNumber: "20270101/001", Organization: "Организация А",
		SentAt:       time.Date(2026, 12, 31, 21, 15, 0, 0, time.UTC),
		AttachmentID: 101, TypeID: 9, TypeName: "Работы", AttachmentName: "Работы 1",
		WorkName: "=2+2", Review: true,
	}}, false)
	require.Equal(t, []string{"Вложения"}, book.GetSheetList())
	rows, err := book.GetRows("Вложения")
	require.NoError(t, err)
	require.Len(t, rows, 4)
	require.Equal(t, [][]string{
		{"№ заявки", "Дата подачи", "Организация", "Тип вложения", "Название вложения", "Наименование работ", "Добавлено вручную"},
		{"20270101/001", "01.01.2027 00:15", "Организация А", "Работы", "Работы 1", "=2+2", "Да"},
	}, rows[2:])
	formula, err := book.GetCellFormula("Вложения", "F4")
	require.NoError(t, err)
	require.Empty(t, formula)
}
