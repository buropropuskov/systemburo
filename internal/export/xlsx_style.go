package export

import (
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/xuri/excelize/v2"
)

// Цвета и шрифт совпадают с браузерными выгрузками в frontend/src/utils/excelSheet.js.
const xlsxBodyCharRatio = 1.15

func formatXLSXTable(f *excelize.File, sheet string, t Table, headerRow int, widths []float64) error {
	if len(t.Headers) == 0 {
		return nil
	}
	lastColumn, err := excelize.ColumnNumberToName(len(widths))
	if err != nil {
		return err
	}
	border := make([]excelize.Border, 0, 4)
	for _, edge := range []string{"top", "bottom", "left", "right"} {
		border = append(border, excelize.Border{Type: edge, Color: "E6E6E6", Style: 1})
	}
	headerStyle, err := f.NewStyle(&excelize.Style{
		Font:      &excelize.Font{Family: "Verdana", Size: 10.25, Bold: true, Color: "FFFFFF"},
		Fill:      excelize.Fill{Type: "pattern", Pattern: 1, Color: []string{"4F5BDF"}},
		Border:    border,
		Alignment: &excelize.Alignment{Horizontal: "center", Vertical: "center", WrapText: true},
	})
	if err != nil {
		return err
	}
	if err := applyXLSXRowStyle(f, sheet, lastColumn, headerRow, headerStyle, xlsxRowHeight(t.Headers, widths, 1.45, 25)); err != nil {
		return err
	}
	var bodyStyles [2]int
	for i, color := range []string{"F0F5FF", "E0E9FF"} {
		bodyStyles[i], err = f.NewStyle(&excelize.Style{
			Font:      &excelize.Font{Family: "Verdana", Size: 9, Color: "333333"},
			Fill:      excelize.Fill{Type: "pattern", Pattern: 1, Color: []string{color}},
			Border:    border,
			Alignment: &excelize.Alignment{Vertical: "center", WrapText: true},
		})
		if err != nil {
			return err
		}
	}
	for i, cells := range t.Rows {
		if err := applyXLSXRowStyle(f, sheet, lastColumn, headerRow+1+i, bodyStyles[i%2],
			xlsxRowHeight(cells, widths, xlsxBodyCharRatio, 20)); err != nil {
			return err
		}
	}
	return setXLSXPrintLayout(f, sheet, headerRow, widths)
}

func applyXLSXRowStyle(f *excelize.File, sheet, lastColumn string, row, style int, height float64) error {
	if err := f.SetCellStyle(sheet, fmt.Sprintf("A%d", row), fmt.Sprintf("%s%d", lastColumn, row), style); err != nil {
		return err
	}
	return f.SetRowHeight(sheet, row, height)
}

func xlsxRowHeight(cells []string, widths []float64, ratio, base float64) float64 {
	height := base
	for i, cell := range cells {
		charsPerLine := max(1, int((widths[i]-colWidthPad)/ratio))
		lines := 0
		for _, line := range strings.Split(cell, "\n") {
			lines += max(1, (utf8.RuneCountInString(line)+charsPerLine-1)/charsPerLine)
		}
		height = max(height, 14*float64(lines)+6)
	}
	return min(height, 409)
}

func setXLSXPrintLayout(f *excelize.File, sheet string, headerRow int, widths []float64) error {
	orientation := "portrait"
	totalWidth := 0.0
	for _, width := range widths {
		totalWidth += width
	}
	if totalWidth > 95 {
		orientation = "landscape"
	}
	const paperA4 = 9
	paperSize := paperA4
	layout := &excelize.PageLayoutOptions{Size: &paperSize, Orientation: &orientation}
	// Широкие реестры печатаются на нескольких листах по горизонтали, чтобы
	// размер шрифта не становился слишком мелким.
	if totalWidth <= 165 {
		fit, onePage, unlimited := true, 1, 0
		layout.FitToWidth, layout.FitToHeight = &onePage, &unlimited
		if err := f.SetSheetProps(sheet, &excelize.SheetPropsOptions{FitToPage: &fit}); err != nil {
			return err
		}
	}
	if err := f.SetPageLayout(sheet, layout); err != nil {
		return err
	}
	escapedSheet := strings.ReplaceAll(sheet, "'", "''")
	return f.SetDefinedName(&excelize.DefinedName{
		Name: "_xlnm.Print_Titles", Scope: sheet,
		RefersTo: fmt.Sprintf("'%s'!$%d:$%d", escapedSheet, headerRow, headerRow),
	})
}
