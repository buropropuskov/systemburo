package services

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

func TestBlankPageBreakKeepsFooterTogether(t *testing.T) {
	for _, tc := range []struct {
		name      string
		end, last int
		breaks    []int
	}{
		{"fits", 47, 53, nil},
		{"short", 47, 55, []int{47}},
		{"after repeated header", 100, 108, []int{54, 101}},
		{"fits after repeated header", 100, 106, []int{54}},
		{"two lists", 154, 162, []int{54, 108, 156}},
		{"footer exceeds one page", 47, 120, []int{55, 110}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := excelize.NewFile()
			defer f.Close()
			sheet := f.GetSheetName(0)
			size, scale, margin := 9, uint(95), 5.0/25.4
			require.NoError(t, f.SetPageLayout(sheet, &excelize.PageLayoutOptions{Size: &size, AdjustTo: &scale}))
			require.NoError(t, f.SetPageMargins(sheet, &excelize.PageLayoutMarginsOptions{Top: &margin, Bottom: &margin}))
			for i := 1; i <= tc.last; i++ {
				require.NoError(t, f.SetRowHeight(sheet, i, 15.4))
			}
			require.NoError(t, f.SetCellStr(sheet, "A29", "Позиция"))
			require.NoError(t, f.SetCellStr(sheet, "A30", "Строка"))
			tables := []tableForPagination{{headerRow: 29, firstRow: 30, lastRow: tc.end}}
			if tc.name == "two lists" {
				tables[0].lastRow = 70
				tables = append(tables, tableForPagination{headerRow: 71, firstRow: 72, lastRow: tc.end})
				require.NoError(t, f.SetCellStr(sheet, "A71", "Оборудование"))
			}
			require.NoError(t, f.SetCellStr(sheet, fmt.Sprintf("A%d", tc.end+1), "Согласовано"))
			require.NoError(t, f.SetCellStr(sheet, fmt.Sprintf("A%d", tc.last), "Подпись"))
			last, err := lastMarkupRow(f, sheet)
			require.NoError(t, err)
			_, err = insertRepeatedHeaders(f, sheet, tables, last, nil)
			require.NoError(t, err)
			value, err := f.GetCellValue(sheet, fmt.Sprintf("A%d", last+tables[len(tables)-1].lastRow-tc.end))
			require.NoError(t, err)
			require.Equal(t, "Подпись", value)
			layout, err := f.GetPageLayout(sheet)
			require.NoError(t, err)
			require.Equal(t, scale, *layout.AdjustTo)
			// Сверяем разрывы именно сохранённого XLSX, включая сдвиг после повтора шапки.
			buf, err := f.WriteToBuffer()
			require.NoError(t, err)
			reader, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
			require.NoError(t, err)
			src, err := reader.Open("xl/worksheets/sheet1.xml")
			require.NoError(t, err)
			defer src.Close()
			var data struct {
				Breaks []struct {
					ID int `xml:"id,attr"`
				} `xml:"rowBreaks>brk"`
			}
			require.NoError(t, xml.NewDecoder(src).Decode(&data))
			var got []int
			for _, b := range data.Breaks {
				got = append(got, b.ID)
			}
			require.Equal(t, tc.breaks, got)
		})
	}
}
