// Package export рендерит формат-нейтральные табличные данные (export.Table) в
// файлы для выгрузки: Excel (excelize) и PDF (go-pdf/fpdf со встроенным
// кириллическим шрифтом). Пакет не знает домена - значения приходят уже строками;
// доменное форматирование (статусы, даты) делает вызывающая сторона.
package export

import (
	"bytes"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/go-pdf/fpdf"
	"github.com/xuri/excelize/v2"
)

// MIME-типы генерируемых файлов.
const (
	MIMEXLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
	MIMEPDF  = "application/pdf"
)

// pdfFontFamily - имя, под которым регистрируется встроенный кириллический шрифт.
const pdfFontFamily = "DejaVu"

// Table - формат-нейтральные табличные данные для выгрузки: заголовок документа,
// подзаголовок (напр. дата снимка), шапка колонок и строки. Значения уже приведены
// к строкам вызывающей стороной.
type Table struct {
	Title    string
	Subtitle string
	Headers  []string
	Rows     [][]string
}

// ToXLSX рендерит таблицу в .xlsx и возвращает байты файла.
func ToXLSX(t Table) ([]byte, error) {
	return ToXLSXMulti([]Table{t})
}

// ToXLSXMulti рендерит несколько таблиц в одну книгу - лист на таблицу. Имя листа
// берётся из Table.Title, потому что для получателя книги вкладка «Проходы» понятнее,
// чем «Лист2».
//
// Нужно там, где выгрузка не одна таблица, а справка из разделов: сведения о человеке
// (#2356) - это его данные, участие в заявках, проходы и привязки к постам, и сводить
// их в одну плоскую таблицу значит сделать файл нечитаемым.
func ToXLSXMulti(tables []Table) ([]byte, error) {
	if len(tables) == 0 {
		return nil, fmt.Errorf("нечего выгружать: ни одной таблицы")
	}

	f := excelize.NewFile()
	defer func() { _ = f.Close() }()

	for i, t := range tables {
		sheet := sheetNameFor(t, i)
		if i == 0 {
			if err := f.SetSheetName(f.GetSheetName(0), sheet); err != nil {
				return nil, fmt.Errorf("не удалось назвать первый лист: %w", err)
			}
		} else if _, err := f.NewSheet(sheet); err != nil {
			return nil, fmt.Errorf("не удалось создать лист %q: %w", sheet, err)
		}
		if err := writeSheet(f, sheet, t); err != nil {
			return nil, err
		}
	}

	buf, err := f.WriteToBuffer()
	if err != nil {
		return nil, fmt.Errorf("failed to write xlsx: %w", err)
	}
	return buf.Bytes(), nil
}

// sheetNameFor - имя листа из заголовка таблицы. Excel не принимает символы \ / ? * [ ]
// и длину больше 31 знака, поэтому имя чистится; пустой заголовок даёт «Лист N».
func sheetNameFor(t Table, index int) string {
	name := strings.TrimSpace(t.Title)
	for _, bad := range []string{"\\", "/", "?", "*", "[", "]", ":"} {
		name = strings.ReplaceAll(name, bad, " ")
	}
	name = strings.Join(strings.Fields(name), " ")
	if name == "" {
		return fmt.Sprintf("Лист %d", index+1)
	}
	if utf8.RuneCountInString(name) > 31 {
		runes := []rune(name)
		name = string(runes[:31])
	}
	return name
}

// writeSheet раскладывает одну таблицу на готовый лист.
func writeSheet(f *excelize.File, sheet string, t Table) error {
	row := 1
	if t.Title != "" {
		setCell(f, sheet, 1, row, t.Title)
		row++
	}
	if t.Subtitle != "" {
		setCell(f, sheet, 1, row, t.Subtitle)
		row++
	}
	if row > 1 {
		row++ // пустая строка-разделитель между шапкой документа и таблицей
	}

	headerRow := row
	for i, h := range t.Headers {
		setCell(f, sheet, i+1, headerRow, h)
	}
	row++
	for _, r := range t.Rows {
		for i, v := range r {
			setCell(f, sheet, i+1, row, v)
		}
		row++
	}

	widths := adjustColWidths(f, sheet, t.Headers, t.Rows)
	if err := formatXLSXTable(f, sheet, t, headerRow, widths); err != nil {
		return err
	}
	return enableFilterAndFreeze(f, sheet, headerRow, len(t.Headers), len(t.Rows))
}

// enableFilterAndFreeze вешает на шапку автофильтр и закрепляет её при прокрутке.
// Без этого выгрузка открывается «плоским» листом: чтобы отобрать строки или просто
// не терять шапку на второй сотне записей, получатель каждый раз делает это руками.
//
// Диапазон фильтра идёт от строки шапки до последней строки данных: excelize вешает
// фильтр на прямоугольник, и указать одну строку шапки недостаточно - Excel тогда
// считает таблицей только её. Пустая выборка (0 строк) - лист остаётся без фильтра:
// фильтровать нечего, а диапазон из одной строки Excel открывает с предупреждением.
func enableFilterAndFreeze(f *excelize.File, sheet string, headerRow, cols, rows int) error {
	if cols == 0 {
		return nil
	}
	// Закрепляем всё, что выше первой строки данных: у выгрузок с заголовком и
	// подзаголовком это шапка документа плюс шапка таблицы, у голых - только шапка.
	firstDataRow := headerRow + 1
	if err := f.SetPanes(sheet, &excelize.Panes{
		Freeze:      true,
		YSplit:      headerRow,
		TopLeftCell: fmt.Sprintf("A%d", firstDataRow),
		ActivePane:  "bottomLeft",
	}); err != nil {
		return fmt.Errorf("закрепление шапки xlsx: %w", err)
	}
	if rows == 0 {
		return nil
	}

	lastCol, err := excelize.ColumnNumberToName(cols)
	if err != nil {
		return fmt.Errorf("имя последнего столбца xlsx: %w", err)
	}
	rangeRef := fmt.Sprintf("A%d:%s%d", headerRow, lastCol, headerRow+rows)
	if err := f.AutoFilter(sheet, rangeRef, nil); err != nil {
		return fmt.Errorf("автофильтр xlsx: %w", err)
	}
	return nil
}

// Границы адаптивной ширины столбца xlsx (в «символах» - единица ширины excelize,
// примерно равная числу знаков моноширинного текста).
const (
	minColWidth = 10.0
	maxColWidth = 50.0
	colWidthPad = 2.0 // запас на пропорциональный шрифт и отступы ячейки
)

// adjustColWidths подгоняет ширину каждого столбца под самое длинное значение (шапка или
// ячейка) в пределах [minColWidth, maxColWidth]. Без этого excelize оставляет всем
// дефолтные ~8.43 знака, и длинные значения (организация, места разгрузки) обрезаются.
func adjustColWidths(f *excelize.File, sheet string, headers []string, rows [][]string) []float64 {
	cols := len(headers)
	for _, r := range rows {
		if len(r) > cols {
			cols = len(r)
		}
	}
	widths := make([]float64, cols)
	for i := range widths {
		w := minColWidth
		if i < len(headers) {
			w = max(w, float64(utf8.RuneCountInString(headers[i]))*1.45+colWidthPad)
		}
		for _, r := range rows {
			if i < len(r) {
				for _, line := range strings.Split(r[i], "\n") {
					w = max(w, float64(utf8.RuneCountInString(line))*xlsxBodyCharRatio+colWidthPad)
				}
			}
		}
		widths[i] = min(w, maxColWidth)
		name, err := excelize.ColumnNumberToName(i + 1)
		if err != nil {
			continue
		}
		_ = f.SetColWidth(sheet, name, name, widths[i])
	}
	return widths
}

// setCell пишет значение в ячейку (col,row) 1-based. Координаты строятся здесь же и
// валидны by construction, поэтому ошибка excelize (только на битом имени листа/
// координате) не наступает - игнорируем осознанно.
func setCell(f *excelize.File, sheet string, col, row int, v string) {
	cell, err := excelize.CoordinatesToCellName(col, row)
	if err != nil {
		return
	}
	_ = f.SetCellValue(sheet, cell, v)
}

// ToPDF рендерит таблицу в PDF (A4 landscape) со встроенным кириллическим шрифтом.
// Шрифт встраивается как FontFile2 (CIDFontType2, Identity-H) - кириллица рендерится
// её собственными глифами, а не заменяется на «?» как у core-шрифтов.
func ToPDF(t Table) ([]byte, error) {
	return ToPDFMulti([]Table{t})
}

// ToPDFMulti рендерит несколько таблиц одним документом - раздел с новой страницы.
// Парная к ToXLSXMulti: справка из разделов должна одинаково читаться в обоих форматах,
// иначе получатель ответа увидит в них разное.
func ToPDFMulti(tables []Table) ([]byte, error) {
	if len(tables) == 0 {
		return nil, fmt.Errorf("нечего выгружать: ни одной таблицы")
	}

	pdf := fpdf.New("L", "mm", "A4", "")
	pdf.AddUTF8FontFromBytes(pdfFontFamily, "", dejaVuSans)
	pdf.SetMargins(10, 10, 10)
	pdf.SetAutoPageBreak(true, 12)
	pdf.AliasNbPages("")
	pdf.SetFooterFunc(func() {
		pdf.SetY(-9)
		pdf.SetFont(pdfFontFamily, "", 8)
		pdf.SetTextColor(82, 92, 108)
		pdf.CellFormat(0, 4, fmt.Sprintf("%d / {nb}", pdf.PageNo()), "", 0, "R", false, 0, "")
	})

	for _, t := range tables {
		pdf.AddPage()
		if err := writePDFSection(pdf, t); err != nil {
			return nil, err
		}
	}

	var buf bytes.Buffer
	if err := pdf.Output(&buf); err != nil {
		return nil, fmt.Errorf("failed to write pdf: %w", err)
	}
	return buf.Bytes(), nil
}

// writePDFSection рисует один раздел на уже открытой странице.
func writePDFSection(pdf *fpdf.Fpdf, t Table) error {
	pageW, _ := pdf.GetPageSize()
	left, top, right, bottom := pdf.GetMargins()
	usableW := pageW - left - right

	pdf.SetTextColor(72, 79, 188)
	pdf.SetFont(pdfFontFamily, "", 9)
	pdf.CellFormat(usableW, 5, "БЮРО ПРОПУСКОВ", "", 1, "L", false, 0, "")
	pdf.SetLineWidth(0.45)
	pdf.SetDrawColor(72, 79, 188)
	pdf.Line(left, pdf.GetY(), pageW-right, pdf.GetY())
	pdf.Ln(3)
	if t.Title != "" {
		pdf.SetTextColor(27, 37, 64)
		pdf.SetFont(pdfFontFamily, "", 21)
		pdf.MultiCell(usableW, 9, t.Title, "", "L", false)
	}
	if t.Subtitle != "" {
		pdf.SetTextColor(82, 92, 108)
		pdf.SetFont(pdfFontFamily, "", 9)
		pdf.MultiCell(usableW, 5, t.Subtitle, "", "L", false)
	}
	if len(t.Headers) == 0 {
		return nil
	}
	pdf.Ln(3)

	fontSize := pdfFitFontSize(pdf, t, usableW)
	pdf.SetFont(pdfFontFamily, "", fontSize)
	widths := pdfColWidths(pdf, t, usableW)
	header, headerLines := splitPDFRow(pdf, t.Headers, widths)
	_, pageH := pdf.GetPageSize()
	bottomY := pageH - bottom
	drawHeader := func() {
		pdf.SetFont(pdfFontFamily, "", fontSize)
		pdf.SetTextColor(27, 37, 64)
		pdf.SetDrawColor(120, 132, 156)
		pdf.SetFillColor(230, 232, 249)
		pdf.SetLineWidth(0.28)
		drawPDFWrappedRow(pdf, header, widths, 0, headerLines)
	}
	continueTable := func() {
		pdf.AddPage()
		pdf.SetFont(pdfFontFamily, "", 9)
		pdf.SetTextColor(82, 92, 108)
		label := truncateToWidth(pdf, "Бюро пропусков / "+t.Title, usableW-2)
		pdf.CellFormat(usableW, pdfContinuationHeadingHeight, label, "", 1, "L", false, 0, "")
		drawHeader()
	}
	drawHeader()
	nextPageCapacity := pdfLinesAvailable(top+pdfContinuationHeadingHeight+pdfRowHeight(headerLines), bottomY)
	for i, cells := range t.Rows {
		wrapped, lines := splitPDFRow(pdf, cells, widths)
		if available := pdfLinesAvailable(pdf.GetY(), bottomY); available == 0 || (lines > available && lines <= nextPageCapacity) {
			continueTable()
		}
		for start := 0; start < lines; {
			count := min(lines-start, pdfLinesAvailable(pdf.GetY(), bottomY))
			if count == 0 {
				return fmt.Errorf("шапка таблицы не оставляет места для строк PDF")
			}
			pdf.SetDrawColor(168, 176, 192)
			pdf.SetLineWidth(0.18)
			if i%2 == 0 {
				pdf.SetFillColor(255, 255, 255)
			} else {
				pdf.SetFillColor(248, 249, 252)
			}
			drawPDFWrappedRow(pdf, wrapped, widths, start, count)
			start += count
			if start < lines {
				continueTable()
			}
		}
	}
	return nil
}

// pdfColWidths раздаёт ширину колонок по фактическому содержимому, а не поровну.
//
// Поровну - значит «Патент» и «-» получают столько же, сколько ФИО с организацией, и
// длинные значения режутся многоточием при пустом месте рядом («Мякотных С…» в справке
// из двенадцати колонок, половина которых занята прочерками). Считаем, сколько нужно
// каждой колонке, и делим доступную ширину пропорционально этой потребности.
//
// Минимум держится, чтобы узкая колонка не схлопнулась в нечитаемую полоску; если
// суммы всё равно не хватает, лишнее срезается у самых широких - им многоточие
// повредит меньше, чем дате или числу.
func pdfColWidths(pdf *fpdf.Fpdf, t Table, usableW float64) []float64 {
	need := pdfContentWidths(pdf, t)
	if len(need) == 0 {
		return need
	}
	minW := min(12.0, usableW/float64(len(need)))

	total := 0.0
	for i := range need {
		if need[i] < minW {
			need[i] = minW
		}
		total += need[i]
	}
	if total <= 0 {
		return need
	}

	// Если места хватает, распределяем остаток, чтобы рамка совпадала с шириной страницы.
	if total <= usableW {
		for i, width := range need {
			need[i] = width * usableW / total
		}
		return need
	}

	// При сжатии сначала сохраняем место для коротких неделимых значений
	// (номер, дата, статус). Длинный комментарий использует оставшуюся ширину.
	out := make([]float64, len(need))
	maxFloor := min(34.0, usableW/float64(len(need)))
	measureFloor := func(row []string) {
		for i, cell := range row[:min(len(row), len(out))] {
			for _, word := range strings.Fields(cell) {
				out[i] = min(maxFloor, max(out[i], pdf.GetStringWidth(word)+3))
			}
		}
	}
	for i := range out {
		out[i] = minW
	}
	measureFloor(t.Headers)
	for _, row := range t.Rows {
		measureFloor(row)
	}
	var used, flexible float64
	for i, floor := range out {
		used += floor
		flexible += max(0, need[i]-floor)
	}
	if flexible > 0 {
		for i, floor := range out {
			out[i] += max(0, need[i]-floor) / flexible * max(0, usableW-used)
		}
	}
	return out
}

// truncateToWidth усекает строку до ширины maxW (в единицах документа), добавляя
// многоточие. Нужен потому, что fpdf.CellFormat не переносит и не обрезает текст сам.
func truncateToWidth(pdf *fpdf.Fpdf, s string, maxW float64) string {
	if maxW <= 0 {
		return ""
	}
	if pdf.GetStringWidth(s) <= maxW {
		return s
	}
	runes := []rune(s)
	for len(runes) > 0 {
		runes = runes[:len(runes)-1]
		if pdf.GetStringWidth(string(runes)+"…") <= maxW {
			return string(runes) + "…"
		}
	}
	return ""
}

// pdfFitFontSize подбирает размер шрифта так, чтобы таблица уместилась по ширине.
//
// Начинаем с обычных 8 пунктов и спускаемся до 6: за этой границей текст становится
// нечитаемым, и переносить строки лучше, чем мельчить дальше.
func pdfFitFontSize(pdf *fpdf.Fpdf, t Table, usableW float64) float64 {
	const (
		maxSize = 8.0
		minSize = 6.0
	)
	if len(t.Headers) <= 5 {
		return maxSize
	}
	for size := maxSize; size > minSize; size -= 0.5 {
		pdf.SetFont(pdfFontFamily, "", size)
		if pdfNeededWidth(pdf, t) <= usableW {
			return size
		}
	}
	return minSize
}

// pdfContentWidths - сколько ширины просит каждая колонка по своему содержимому.
func pdfContentWidths(pdf *fpdf.Fpdf, t Table) []float64 {
	const padding = 3.0
	need := make([]float64, len(t.Headers))
	for i, h := range t.Headers {
		need[i] = pdf.GetStringWidth(h) + padding
	}
	for _, row := range t.Rows {
		for i, cell := range row {
			if i >= len(need) {
				break
			}
			if w := pdf.GetStringWidth(cell) + padding; w > need[i] {
				need[i] = w
			}
		}
	}
	return need
}

// pdfNeededWidth - сколько ширины просит таблица при текущем шрифте.
func pdfNeededWidth(pdf *fpdf.Fpdf, t Table) float64 {
	total := 0.0
	for _, w := range pdfContentWidths(pdf, t) {
		total += w
	}
	return total
}
