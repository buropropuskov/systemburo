package services

import (
	"fmt"
	"sort"

	"github.com/xuri/excelize/v2"
)

// Пагинация бланка: когда таблица не помещается на страницу, её продолжение на
// следующей странице должно начинаться со своей шапки столбцов.
//
// Сквозная строка Excel (Print_Titles) для этого не годится: она одна на лист и
// печатается на КАЖДОЙ странице, поэтому у бланка с двумя таблицами (сотрудники и
// ввозимый товар) над второй висела бы шапка первой. Поэтому разбиение считаем сами:
// высоты строк в бланках заданы явно, а размер листа, поля и масштаб лежат в самом
// шаблоне - этого достаточно, чтобы посчитать, где ляжет разрыв, и поставить его
// принудительно, а перед продолжением таблицы вставить копию её шапки.

// paperHeightsInch - высота листа в дюймах по коду размера бумаги Excel. Перечислены
// форматы, которые встречаются в бланках бюро; для остальных берём A4.
var paperHeightsInch = map[int]float64{
	1:  11.0,  // Letter
	5:  14.0,  // Legal
	8:  16.54, // A3
	9:  11.69, // A4
	11: 8.27,  // A5
}

const (
	// При печати Excel округляет высоты строк и учитывает область печати
	// принтера. Запас 2% (около 16 пт на A4) предотвращает автоматический
	// разрыв на строку раньше ручного, который отделил бы её от заголовка.
	excelPageFill          = 0.98
	defaultPaperHeightInch = 11.69 // A4
	defaultRowHeightPt     = 15.0
	pointsPerInch          = 72.0
)

// tableForPagination - таблица бланка в координатах готового файла: строка её шапки и
// строки данных. Шапка - строка над списком, как размечены бланки.
type tableForPagination struct {
	headerRow int
	firstRow  int
	lastRow   int
}

// pageContentHeightPt - сколько пунктов содержимого помещается на печатной странице.
// Учитываем размер листа, ориентацию, вертикальные поля и масштаб печати: при 95%
// на странице помещается больше строк, чем при 100%.
func pageContentHeightPt(f *excelize.File, sheet string) (float64, error) {
	height := defaultPaperHeightInch
	scale := 100.0

	layout, err := f.GetPageLayout(sheet)
	if err != nil {
		return 0, fmt.Errorf("параметры страницы бланка: %w", err)
	}
	if layout.Size != nil {
		if h, ok := paperHeightsInch[*layout.Size]; ok {
			height = h
		}
	}
	if layout.Orientation != nil && *layout.Orientation == "landscape" {
		height = paperWidthInch(layout.Size)
	}
	if layout.AdjustTo != nil && *layout.AdjustTo >= 10 && *layout.AdjustTo <= 400 {
		scale = float64(*layout.AdjustTo)
	}

	top, bottom := 0.75, 0.75
	margins, err := f.GetPageMargins(sheet)
	if err != nil {
		return 0, fmt.Errorf("поля страницы бланка: %w", err)
	}
	if margins.Top != nil {
		top = *margins.Top
	}
	if margins.Bottom != nil {
		bottom = *margins.Bottom
	}

	usable := (height - top - bottom) * pointsPerInch
	if usable <= 0 {
		return 0, fmt.Errorf("поля не оставляют места для печати бланка")
	}
	// Масштаб печати сжимает содержимое, поэтому на страницу влезает больше пунктов.
	return usable * 100.0 / scale, nil
}

// paperWidthInch - ширина листа в дюймах: нужна для альбомной ориентации, где по
// вертикали идёт короткая сторона.
func paperWidthInch(size *int) float64 {
	widths := map[int]float64{1: 8.5, 5: 8.5, 8: 11.69, 9: 8.27, 11: 5.83}
	if size != nil {
		if w, ok := widths[*size]; ok {
			return w
		}
	}
	return 8.27
}

// rowHeightPt - высота строки в пунктах. У бланков высоты заданы явно; на всякий случай
// подстраховываемся значением по умолчанию, чтобы нулевая высота не давала бесконечный
// цикл при разбиении.
func rowHeightPt(f *excelize.File, sheet string, row int) (float64, error) {
	h, err := f.GetRowHeight(sheet, row)
	if err != nil {
		return 0, fmt.Errorf("высота строки %d: %w", row, err)
	}
	if h <= 0 {
		return defaultRowHeightPt, nil
	}
	return h, nil
}

// keepFooterTogether переносит нижние реквизиты целиком. Если после
// последнего списка больше страницы, сохраняем обычное разбиение по строкам.
func keepFooterTogether(f *excelize.File, sheet string, first, last int, used, pageHeight float64) (bool, error) {
	height := 0.0
	for row := first; row <= last; row++ {
		h, err := rowHeightPt(f, sheet, row)
		if err != nil {
			return false, err
		}
		height += h
		if height > pageHeight {
			return false, nil
		}
	}
	if used > 0 && used+height > pageHeight*excelPageFill {
		return true, setPageBreak(f, sheet, first)
	}
	return true, nil
}

// insertRepeatedHeaders расставляет разрывы страниц и повторяет шапку той таблицы,
// которая переходит на следующую страницу. Возвращает сдвиги в координатах шаблона.
func insertRepeatedHeaders(f *excelize.File, sheet string, tables []tableForPagination, lastRow int, sectionShifts []rowShift) ([]rowShift, error) {
	if len(tables) == 0 || lastRow < 1 {
		return nil, nil
	}
	pageHeight, err := pageContentHeightPt(f, sheet)
	if err != nil {
		return nil, err
	}
	applied := appliedShifts(sectionShifts)
	footerStart := 1
	for _, table := range tables {
		footerStart = max(footerStart, table.lastRow+1)
	}
	var headerShifts []rowShift
	used := 0.0
	for row := 1; row <= lastRow+len(headerShifts); row++ {
		// Нижние реквизиты идут за последним списком. Повторы шапок
		// сдвигают весь блок, но не меняют его высоту.
		if row == footerStart+len(headerShifts) {
			done, err := keepFooterTogether(f, sheet, row, lastRow+len(headerShifts), used, pageHeight)
			if err != nil {
				return nil, err
			}
			if done {
				break
			}
		}
		h, err := rowHeightPt(f, sheet, row)
		if err != nil {
			return nil, err
		}
		if h > pageHeight {
			return nil, fmt.Errorf("строка %d не помещается на странице бланка", row)
		}
		table := tableAt(tables, row)
		limit := pageHeight
		if table != nil {
			limit *= excelPageFill
		}
		if used == 0 || used+h <= limit {
			used += h
			continue
		}

		// Вставка шапки сдвигает текущую строку. Разрыв ставим перед шапкой.
		used = h
		if table != nil && table.headerRow > 0 {
			headerHeight, err := rowHeightPt(f, sheet, table.headerRow)
			if err != nil {
				return nil, err
			}
			if headerHeight+h > pageHeight {
				return nil, fmt.Errorf("шапка таблицы и строка %d не помещаются на странице", row)
			}
			if row == table.firstRow {
				// Перед первой строкой уже есть шапка. Переносим обе
				// строки вместе, не вставляя дополнительную копию.
				if table.headerRow > 1 {
					if err := setPageBreak(f, sheet, table.headerRow); err != nil {
						return nil, err
					}
				}
				used += headerHeight
				continue
			}
			// Шапка может быть первой вставкой, даже если список уместился в шаблон.
			if len(applied) == 0 && len(headerShifts) == 0 {
				if err := prepareBlankDrawing(f, sheet); err != nil {
					return nil, err
				}
			}
			if err := f.DuplicateRowTo(sheet, table.headerRow, row); err != nil {
				return nil, fmt.Errorf("повтор шапки перед строкой %d: %w", row, err)
			}
			shiftTablesFrom(tables, row, 1)
			headerShifts = append(headerShifts, rowShift{
				fromRow: templateRowOf(row, applied, len(headerShifts)),
				offset:  1,
			})
			used += headerHeight
			if err := setPageBreak(f, sheet, row); err != nil {
				return nil, err
			}
			row++ // перенесённую строку уже учли вместе с шапкой
			continue
		}
		if err := setPageBreak(f, sheet, row); err != nil {
			return nil, err
		}
	}
	return headerShifts, nil
}

// appliedShift - расширение списка в координатах готового файла: с какой строки оно
// сдвинуло разметку и на сколько строк.
type appliedShift struct {
	realFrom int
	offset   int
}

// appliedShifts переводит сдвиги секций из координат шаблона в координаты готового
// файла: каждое следующее расширение уезжает вниз на все предыдущие.
func appliedShifts(shifts []rowShift) []appliedShift {
	ordered := make([]rowShift, 0, len(shifts))
	for _, sh := range shifts {
		if sh.offset > 0 {
			ordered = append(ordered, sh)
		}
	}
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].fromRow < ordered[j].fromRow })

	out := make([]appliedShift, 0, len(ordered))
	acc := 0
	for _, sh := range ordered {
		out = append(out, appliedShift{realFrom: sh.fromRow + acc, offset: sh.offset})
		acc += sh.offset
	}
	return out
}

// templateRowOf - какой строке шаблона соответствует строка готового файла: вычитаем
// расширения списков выше неё и уже вставленные шапки.
func templateRowOf(realRow int, applied []appliedShift, headersAbove int) int {
	// Координаты applied не включают повторы шапок. Разрыв внутри вставки
	// сдвигает только то, что в шаблоне начиналось ПОСЛЕ исходной таблицы.
	beforeHeaders := realRow - headersAbove
	row := beforeHeaders
	for _, sh := range applied {
		if sh.realFrom >= beforeHeaders {
			break
		}
		row -= min(sh.offset, beforeHeaders-sh.realFrom)
	}
	if row < 1 {
		return 1
	}
	return row
}

// lastMarkupRow - последняя строка с разметкой: ниже неё считать разбиение незачем.
func lastMarkupRow(f *excelize.File, sheet string) (int, error) {
	rows, err := f.GetRows(sheet)
	if err != nil {
		return 0, fmt.Errorf("чтение разметки листа: %w", err)
	}
	return len(rows), nil
}

// setPageBreak ставит горизонтальный разрыв перед строкой row.
func setPageBreak(f *excelize.File, sheet string, row int) error {
	cell, err := excelize.CoordinatesToCellName(1, row)
	if err != nil {
		return err
	}
	if err := f.InsertPageBreak(sheet, cell); err != nil {
		return fmt.Errorf("разрыв страницы перед строкой %d: %w", row, err)
	}
	return nil
}

// tableAt - таблица, которой принадлежит строка данных. Шапка таблицы своей строкой
// не считается: повторять её перед самой собой не нужно.
func tableAt(tables []tableForPagination, row int) *tableForPagination {
	for i := range tables {
		if row >= tables[i].firstRow && row <= tables[i].lastRow {
			return &tables[i]
		}
	}
	return nil
}

// shiftTablesFrom сдвигает границы таблиц, оказавшихся ниже вставленной строки.
func shiftTablesFrom(tables []tableForPagination, row, offset int) {
	for i := range tables {
		if tables[i].headerRow >= row {
			tables[i].headerRow += offset
		}
		if tables[i].firstRow >= row {
			tables[i].firstRow += offset
		}
		if tables[i].lastRow >= row {
			tables[i].lastRow += offset
		}
	}
}
