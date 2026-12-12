package services

import (
	"path/filepath"
	"testing"

	"systemburo/internal/models"

	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

func TestReadImportListBoundaries(t *testing.T) {
	tests := []struct {
		name, kind string
		start, end int
		fields     map[string]string
		markup     map[string]string
		values     map[string]string
		want       []int
	}{
		{
			name: "авто с продолжением и разрывом", kind: "cars", start: 19, end: 33,
			fields: map[string]string{"B19": "car.car_number", "G19": "car.unload_place"},
			markup: map[string]string{"A37": "(ответственное лицо)", "G39": "(дд.мм.гггг)"},
			values: map[string]string{"B19": "По факту", "B33": "По факту", "B34": "По факту"},
			want:   []int{19, 33, 34},
		},
		{
			name: "ввоз с продолжением", kind: "items", start: 30, end: 47,
			fields: map[string]string{"B30": "item.name", "R30": "item.count"},
			markup: map[string]string{"A50": "Согласовано", "R51": "(инициалы)", "R53": "(инициалы)"},
			values: map[string]string{"B47": "Груз", "R47": "1", "B48": "Комплект", "R48": "3"},
			want:   []int{47, 48},
		},
		{
			name: "вывоз без данных", kind: "items", start: 30, end: 47,
			fields: map[string]string{"A30": "item.row_number", "B30": "item.name", "R30": "item.count"},
			markup: map[string]string{"A30": "1", "A50": "Согласовано", "R51": "(инициалы)", "R53": "(инициалы)"},
		},
		{
			name: "работы с имуществом", kind: "people", start: 24, end: 38,
			fields: map[string]string{"B24": "employee.last_name", "B42": "item.name", "F42": "item.count"},
			markup: map[string]string{"A40": "Для производства работ", "B41": "Оборудование", "F41": "Количество"},
			values: map[string]string{"B38": "Пример", "B39": "Образец", "F25": "1", "B42": "Груз", "F42": "2"},
			want:   []int{38, 39},
		},
		{
			name: "разовые пропуска", kind: "people", start: 21, end: 40,
			fields: map[string]string{"B21": "employee.last_name", "E21": "employee.position"},
			markup: map[string]string{"A43": "(ответственное лицо)", "E46": "дата", "E50": "подпись", "B52": "дата", "B53": "МП"},
			values: map[string]string{"B21": "Образец"},
			want:   []int{21},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tpl := &models.AttachmentTemplate{
				FilePath: filepath.Join(t.TempDir(), "template.xlsx"), ListStartRow: tt.start, ListEndRow: tt.end,
			}
			for cell, path := range tt.fields {
				tpl.Mappings = append(tpl.Mappings, models.AttachmentTemplateMapping{
					FieldPath: path, CellRef: cell, IsListField: true,
				})
			}
			if tt.kind == "people" && itemsSectionStart(tpl.Mappings) > 0 {
				tpl.ItemsMaxListRows = 8
			}
			f := excelize.NewFile()
			defer f.Close()
			sheet := f.GetSheetName(0)
			for cell, value := range tt.markup {
				require.NoError(t, f.SetCellStr(sheet, cell, value))
			}
			require.NoError(t, f.SaveAs(tpl.FilePath))
			for cell, value := range tt.values {
				require.NoError(t, f.SetCellStr(sheet, cell, value))
			}
			list, err := readImportList(f, tpl, tt.kind)
			require.NoError(t, err)
			var got []int
			for _, row := range list {
				got = append(got, row.number)
			}
			require.Equal(t, tt.want, got)
		})
	}
}

func TestImportListShiftedSection(t *testing.T) {
	tpl := &models.AttachmentTemplate{
		ListStartRow: 2, ListEndRow: 3, ItemsMaxListRows: 2,
		Mappings: []models.AttachmentTemplateMapping{
			{CellRef: "A2", FieldPath: "employee.last_name", IsListField: true},
			{CellRef: "A5", FieldPath: "item.name", IsListField: true},
		},
	}
	original := [][]string{{"Фамилия"}, nil, nil, {"ТМЦ", "Количество"}}
	rows := [][]string{{"Фамилия"}, {"Пример"}, nil, {"ТМЦ"}, {"Образец"}, {"ТМЦ", "Количество"}, {"Груз", "2"}}
	list, err := selectImportList(rows, original, tpl, "people")
	require.NoError(t, err)
	require.Len(t, list, 3)
	require.Equal(t, 4, list[1].number)
	require.Equal(t, 5, list[2].number)

	_, err = selectImportList(rows[:5], original, tpl, "people")
	require.ErrorContains(t, err, "Не найден конец списка")

	// Если у второй таблицы нет текстовой шапки, всё равно учитываем её привязки.
	list, err = selectImportList(rows, nil, tpl, "people")
	require.NoError(t, err)
	require.Len(t, list, 2)
	require.Equal(t, 4, list[1].number)
}

func TestImportListPrintedRows(t *testing.T) {
	tpl := &models.AttachmentTemplate{
		ListStartRow: 2, ListEndRow: 3,
		Mappings: []models.AttachmentTemplateMapping{
			{CellRef: "B2", FieldPath: "item.name", IsListField: true},
			{CellRef: "C2", FieldPath: "item.count", IsListField: true},
			{CellRef: "B4", FieldPath: blankSubmissionRevisionField},
		},
	}
	header := []string{"№", "Груз", "Количество"}
	original := [][]string{header, nil, nil, nil, nil, {"Согласовано"}}
	for _, label := range []string{"Редакция ПД при подаче: № 22", "Редакция ПД при подаче не зафиксирована"} {
		rows := [][]string{header, {"1", "Ящик", "2"}, nil, {"", label}, nil, {"Согласовано"}}
		list, err := selectImportList(rows, original, tpl, "items")
		require.NoError(t, err)
		require.Len(t, list, 1)
		// Печатная шапка и продолжение сдвинули редакцию вместе с подписью.
		rows = [][]string{header, {"1", "Ящик", "2"}, header, {"2", "Груз", "1"}, {"", label}, nil, {"Согласовано"}}
		list, err = selectImportList(rows, original, tpl, "items")
		require.NoError(t, err)
		require.Len(t, list, 2)
		require.Equal(t, 4, list[1].number)
		// На месте служебного поля пользователь может вписать настоящий груз.
		rows[4] = []string{"", "Редакция каталога"}
		list, err = selectImportList(rows, original, tpl, "items")
		require.NoError(t, err)
		require.Len(t, list, 3)
	}
}
