package services

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"systemburo/internal/models"

	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

func renderTestTemplate(t *testing.T, edit func(*excelize.File, string)) ([]byte, models.AttachmentTemplate) {
	t.Helper()
	f := excelize.NewFile()
	defer f.Close()
	sheet := f.GetSheetName(0)
	for ref, value := range map[string]string{
		"A2": "Номер", "B2": "Сотрудник", "A6": "Номер", "B6": "Имущество", "A9": "Подпись",
	} {
		require.NoError(t, f.SetCellStr(sheet, ref, value))
	}
	style, err := f.NewConditionalStyle(&excelize.Style{
		Fill: excelize.Fill{Type: "pattern", Pattern: 1, Color: []string{"FFC7CE"}},
	})
	require.NoError(t, err)
	require.NoError(t, f.SetConditionalFormat(sheet, "A9:B9", []excelize.ConditionalFormatOptions{
		{Type: "formula", Criteria: `$A$9=""`, Format: &style},
	}))
	if edit != nil {
		edit(f, sheet)
	}
	buf, err := f.WriteToBuffer()
	require.NoError(t, err)
	tpl := models.AttachmentTemplate{
		FilePath:     filepath.Join(t.TempDir(), "template.xlsx"),
		ListStartRow: 3, ListEndRow: 4, ItemsListStartRow: 7, ItemsListEndRow: 8,
		Mappings: []models.AttachmentTemplateMapping{
			{CellRef: "A3", FieldPath: "employee.row_number", IsListField: true},
			{CellRef: "B3", FieldPath: "employee.last_name", IsListField: true},
			{CellRef: "A7", FieldPath: "item.row_number", IsListField: true},
			{CellRef: "B7", FieldPath: "item.name", IsListField: true},
			{CellRef: "B9", FieldPath: "custom.1"},
		},
	}
	require.NoError(t, os.WriteFile(tpl.FilePath, buf.Bytes(), 0o600))
	return buf.Bytes(), tpl
}

func renderTestContext(count int) *BlankContext {
	bctx := &BlankContext{
		Attachment:   &models.Attachment{AttachmentType: "people"},
		CustomValues: map[int]string{1: "Строка 1\nСтрока 2"},
	}
	for i := 1; i <= count; i++ {
		name := fmt.Sprintf("Сотрудник %d", i)
		bctx.Employees = append(bctx.Employees, models.Employee{LastName: &name})
		bctx.ApplicationItems = append(bctx.ApplicationItems, ApplicationItemRow{Name: fmt.Sprintf("Предмет %d", i)})
	}
	return bctx
}

func TestRenderBlankTablesAndReimport(t *testing.T) {
	data, tpl := renderTestTemplate(t, nil)
	for _, count := range []int{1, 4, 70} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			bctx := renderTestContext(count)
			out, err := (&attachmentBlankService{}).renderBlank(data, tpl, bctx)
			require.NoError(t, err)
			f, err := OpenSpreadsheet(out)
			require.NoError(t, err)
			defer f.Close()
			sheet := f.GetSheetName(0)
			rows, err := f.GetRows(sheet)
			require.NoError(t, err)
			var peopleHeaders, itemHeaders, items int
			for _, row := range rows {
				value := cellAt(row, 2)
				switch {
				case value == "Сотрудник":
					peopleHeaders++
				case value == "Имущество":
					itemHeaders++
				case strings.HasPrefix(value, "Предмет "):
					require.Equal(t, fmt.Sprintf("Предмет %d", items+1), value)
					items++
				}
			}
			require.Equal(t, count, items)
			if count == 70 {
				require.Greater(t, peopleHeaders, 1)
				require.Greater(t, itemHeaders, 1)
			} else {
				require.Equal(t, 1, peopleHeaders)
				require.Equal(t, 1, itemHeaders)
			}
			last := len(rows)
			require.Equal(t, "Подпись", cellAt(rows[last-1], 1))
			require.Equal(t, bctx.CustomValues[1], cellAt(rows[last-1], 2))
			formats, err := f.GetConditionalFormats(sheet)
			require.NoError(t, err)
			rules := formats[fmt.Sprintf("A%d:B%d", last, last)]
			require.Len(t, rules, 1)
			require.Equal(t, fmt.Sprintf(`$A$%d=""`, last), rules[0].Criteria)
			list, err := readImportList(f, &tpl, "people")
			require.NoError(t, err)
			require.Len(t, list, count)
			for i, row := range list {
				require.Equal(t, *bctx.Employees[i].LastName, cellAt(row.cells, 2))
			}
		})
	}
}

func TestRenderBlankStopsOnError(t *testing.T) {
	for _, tc := range []struct {
		name string
		edit func(*models.AttachmentTemplate, *BlankContext)
	}{
		{"пересечение таблиц", func(tpl *models.AttachmentTemplate, _ *BlankContext) {
			tpl.ListEndRow = 7
		}},
		{"превышение вместимости", func(tpl *models.AttachmentTemplate, _ *BlankContext) {
			tpl.MaxListRows = 3
		}},
		{"расширение за пределы листа", func(tpl *models.AttachmentTemplate, _ *BlankContext) {
			tpl.ListStartRow, tpl.ListEndRow = excelize.TotalRows, excelize.TotalRows
		}},
		{"ошибка ячейки списка", func(tpl *models.AttachmentTemplate, _ *BlankContext) {
			tpl.Mappings[1].CellRef = "?"
		}},
		{"значение шапки слишком длинное", func(_ *models.AttachmentTemplate, bctx *BlankContext) {
			bctx.CustomValues[1] = strings.Repeat("я", excelize.TotalCellChars+1)
		}},
		{"значение второй таблицы слишком длинное", func(_ *models.AttachmentTemplate, bctx *BlankContext) {
			bctx.ApplicationItems[2].Name = strings.Repeat("я", excelize.TotalCellChars+1)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data, tpl := renderTestTemplate(t, nil)
			bctx := renderTestContext(3)
			tc.edit(&tpl, bctx)
			out, err := (&attachmentBlankService{}).renderBlank(data, tpl, bctx)
			require.Error(t, err)
			require.Nil(t, out)
		})
	}
}

func TestRenderBlankPaginationErrors(t *testing.T) {
	data, tpl := renderTestTemplate(t, func(f *excelize.File, sheet string) {
		scale := uint(400)
		require.NoError(t, f.SetPageLayout(sheet, &excelize.PageLayoutOptions{AdjustTo: &scale}))
		require.NoError(t, f.SetRowHeight(sheet, 2, 110))
		require.NoError(t, f.SetRowHeight(sheet, 3, 110))
	})
	out, err := (&attachmentBlankService{}).renderBlank(data, tpl, renderTestContext(1))
	require.ErrorContains(t, err, "не помещаются")
	require.Nil(t, out)

	f := excelize.NewFile()
	defer f.Close()
	require.Error(t, setPageBreak(f, "нет листа", 2))
	_, err = lastMarkupRow(f, "нет листа")
	require.Error(t, err)
	_, err = insertRepeatedHeaders(f, "нет листа", []tableForPagination{{firstRow: 2, lastRow: 4}}, 4, nil)
	require.Error(t, err)
}

func TestTemplateRowOfInsideExpansion(t *testing.T) {
	shifts := appliedShifts([]rowShift{{fromRow: 5, offset: 60}, {fromRow: 9, offset: 20}})
	require.Equal(t, 5, templateRowOf(40, shifts, 0))
	require.Equal(t, 8, templateRowOf(69, shifts, 1))
	require.Equal(t, 9, templateRowOf(80, shifts, 2))
	require.Equal(t, 10, templateRowOf(92, shifts, 2))
}

func TestRenderBlankRepeatedWithoutPersonalColumns(t *testing.T) {
	data, tpl := renderTestTemplate(t, nil)
	tpl.ItemsListStartRow, tpl.ItemsListEndRow = 0, 0
	tpl.Mappings = []models.AttachmentTemplateMapping{{CellRef: "A3", FieldPath: "custom.1"}}
	ctx := renderTestContext(4)
	ctx.ApplicationItems = nil
	ctx.CustomValues[1] = "Объект"
	out, err := (&attachmentBlankService{}).renderBlank(data, tpl, ctx)
	require.NoError(t, err)
	f, err := OpenSpreadsheet(out)
	require.NoError(t, err)
	defer f.Close()
	for _, cell := range []string{"A3", "A4", "A5", "A6"} {
		value, err := f.GetCellValue(f.GetSheetName(0), cell)
		require.NoError(t, err)
		require.Equal(t, "Объект", value)
	}
}

func TestTemplateNoListKeepsFirstRow(t *testing.T) {
	tpl := models.AttachmentTemplate{IsActive: true}
	err := configureTemplateMappings(&tpl, []models.MappingInput{{CellRef: "A1", FieldPath: "application.organization"}}, map[string]bool{"application.organization": false}, "people")
	require.NoError(t, err)
	require.Zero(t, tpl.MaxListRows)
	require.Zero(t, tpl.ListStartRow)
	require.Error(t, configureTemplateMappings(&tpl, []models.MappingInput{{CellRef: "A1", FieldPath: "employee.last_name", IsListField: true}}, map[string]bool{"employee.last_name": true}, "people"))
}
