package export

import "github.com/go-pdf/fpdf"

const (
	pdfLineHeight                = 4.5
	pdfRowPadding                = 1.0
	pdfContinuationHeadingHeight = 7.0
)

func pdfRowHeight(lines int) float64 {
	return 2*pdfRowPadding + pdfLineHeight*float64(lines)
}

func pdfLinesAvailable(y, bottom float64) int {
	return max(0, int((bottom-y-2*pdfRowPadding)/pdfLineHeight))
}

// splitPDFRow переносит текст до рисования, чтобы вся строка использовала
// одинаковую высоту и не вызывала автоматический переход внутри ячейки.
func splitPDFRow(pdf *fpdf.Fpdf, cells []string, widths []float64) ([][]string, int) {
	columns := make([][]string, len(widths))
	maxLines := 1
	for i, cell := range cells[:min(len(cells), len(widths))] {
		columns[i] = pdf.SplitText(cell, widths[i])
		maxLines = max(maxLines, len(columns[i]))
	}
	return columns, maxLines
}

func drawPDFWrappedRow(pdf *fpdf.Fpdf, cells [][]string, widths []float64, start, count int) {
	left, _, _, _ := pdf.GetMargins()
	x, y := left, pdf.GetY()
	height := pdfRowHeight(count)
	for i, width := range widths {
		pdf.Rect(x, y, width, height, "FD")
		end := min(start+count, len(cells[i]))
		for line := start; line < end; line++ {
			pdf.SetXY(x, y+pdfRowPadding+pdfLineHeight*float64(line-start))
			pdf.CellFormat(width, pdfLineHeight, cells[i][line], "", 0, "L", false, 0, "")
		}
		x += width
	}
	pdf.SetXY(left, y+height)
}
