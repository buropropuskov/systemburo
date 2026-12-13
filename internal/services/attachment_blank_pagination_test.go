package services

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

// Excel ставит автоматический разрыв раньше расчётной нижней границы A4.
// Первая строка продолжения должна идти сразу за повторным заголовком.
func TestBlankPageBreakBeforeExcelAutomaticBreak(t *testing.T) {
	for _, tc := range []struct {
		scale         uint
		firstPageRows int
		height        float64
	}{
		{90, 56, 15.75},
		{95, 54, 15.4},
	} {
		t.Run(fmt.Sprint(tc.scale), func(t *testing.T) {
			f := excelize.NewFile()
			defer f.Close()
			sheet := f.GetSheetName(0)
			size, margin := 9, 5.0/25.4
			require.NoError(t, f.SetPageLayout(sheet, &excelize.PageLayoutOptions{Size: &size, AdjustTo: &tc.scale}))
			require.NoError(t, f.SetPageMargins(sheet, &excelize.PageLayoutMarginsOptions{Top: &margin, Bottom: &margin}))
			require.NoError(t, f.SetCellStr(sheet, "A1", "Номер"))
			last := tc.firstPageRows + 3
			for i := 1; i <= last; i++ {
				require.NoError(t, f.SetRowHeight(sheet, i, tc.height))
				if i > 1 {
					require.NoError(t, f.SetCellInt(sheet, fmt.Sprintf("A%d", i), int64(i-1)))
				}
			}
			shifts, err := insertRepeatedHeaders(f, sheet, []tableForPagination{{headerRow: 1, firstRow: 2, lastRow: last}}, last, nil)
			require.NoError(t, err)
			require.Len(t, shifts, 1)
			rows, err := f.GetRows(sheet)
			require.NoError(t, err)
			require.Equal(t, "Номер", rows[tc.firstPageRows][0])
			require.Equal(t, fmt.Sprint(tc.firstPageRows), rows[tc.firstPageRows+1][0])
			require.Len(t, rows, last+1)
		})
	}
}

// Если на странице осталось место только для шапки следующей таблицы,
// переносим саму шапку, не оставляя перед разрывом её пустую копию.
func TestBlankPageBreakKeepsFirstRowWithHeader(t *testing.T) {
	f := excelize.NewFile()
	defer f.Close()
	sheet := f.GetSheetName(0)
	size, scale, margin := 9, uint(90), 5.0/25.4
	require.NoError(t, f.SetPageLayout(sheet, &excelize.PageLayoutOptions{Size: &size, AdjustTo: &scale}))
	require.NoError(t, f.SetPageMargins(sheet, &excelize.PageLayoutMarginsOptions{Top: &margin, Bottom: &margin}))
	for i := 1; i <= 58; i++ {
		require.NoError(t, f.SetRowHeight(sheet, i, 15.75))
	}
	require.NoError(t, f.SetCellStr(sheet, "A56", "Оборудование"))
	require.NoError(t, f.SetCellStr(sheet, "A57", "Позиция 1"))
	require.NoError(t, f.SetCellStr(sheet, "A58", "Позиция 2"))
	shifts, err := insertRepeatedHeaders(f, sheet, []tableForPagination{{headerRow: 56, firstRow: 57, lastRow: 58}}, 58, nil)
	require.NoError(t, err)
	require.Empty(t, shifts)
	rows, err := f.GetRows(sheet)
	require.NoError(t, err)
	require.Len(t, rows, 58)
	require.Equal(t, "Позиция 1", rows[56][0])
}
