package services

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"path"
	"strings"

	"github.com/xuri/excelize/v2"
)

// Excelize 2.11.1 при явном editAs="twoCell" сдвигает только верхний угол.
// Значение по умолчанию в OOXML то же, но при отсутствии атрибута библиотека
// двигает обе границы независимо. Убираем атрибут до первой вставки, пока
// Excelize не закешировал рисунки. Все сдвиги выполняет сам DuplicateRowTo.
// Работаем только с уже распакованными в пределах OpenSpreadsheet частями.
func prepareBlankDrawing(f *excelize.File, sheet string) error {
	index, err := f.GetSheetIndex(sheet)
	if err != nil || index < 0 {
		return fmt.Errorf("не найден лист бланка %q", sheet)
	}
	sheetPath, err := blankRelatedPart(f, "xl/workbook.xml", "worksheet", f.WorkBook.Sheets.Sheet[index].ID)
	if err != nil || sheetPath == "" {
		return err
	}
	// У листа одна часть DrawingML, её номер не обязан совпадать с номером листа.
	drawing, err := blankRelatedPart(f, sheetPath, "drawing", "")
	if err != nil || drawing == "" {
		return err
	}
	part, ok := f.Pkg.Load(drawing)
	if !ok {
		return nil
	}
	data, err := normalizeBlankAnchors(part.([]byte))
	if err != nil {
		return fmt.Errorf("привязки рисунков бланка: %w", err)
	}
	f.Pkg.Store(drawing, data)
	return nil
}

func blankRelatedPart(f *excelize.File, source, kind, id string) (string, error) {
	dir, base := path.Split(source)
	part, ok := f.Pkg.Load(path.Join(dir, "_rels", base+".rels"))
	if !ok {
		return "", nil
	}
	decoder := xml.NewDecoder(bytes.NewReader(part.([]byte)))
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			return "", nil
		}
		if err != nil {
			return "", fmt.Errorf("связи листа бланка: %w", err)
		}
		start, ok := token.(xml.StartElement)
		if !ok || start.Name.Local != "Relationship" {
			continue
		}
		var rel struct {
			ID         string `xml:"Id,attr"`
			Type       string `xml:"Type,attr"`
			Target     string `xml:"Target,attr"`
			TargetMode string `xml:"TargetMode,attr"`
		}
		if err := decoder.DecodeElement(&rel, &start); err != nil {
			return "", fmt.Errorf("связи листа бланка: %w", err)
		}
		if (id != "" && rel.ID != id) || !strings.HasSuffix(rel.Type, "/"+kind) || rel.TargetMode == "External" {
			continue
		}
		if path.IsAbs(rel.Target) {
			return strings.TrimPrefix(path.Clean(rel.Target), "/"), nil
		}
		return path.Join(dir, rel.Target), nil
	}
}

const blankDrawingNS = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"

// Не сериализуем XML заново: сохраняем префиксы, расширения и содержимое
// рисунков и диаграмм. Атрибуты с тем же именем в чужом пространстве не трогаем.
func normalizeBlankAnchors(data []byte) ([]byte, error) {
	if !bytes.Contains(data, []byte("editAs")) {
		return data, nil
	}
	decoder := xml.NewDecoder(bytes.NewReader(data))
	var out bytes.Buffer
	var depth, copied int
	var namespace string
	for {
		begin := int(decoder.InputOffset())
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		switch tag := token.(type) {
		case xml.StartElement:
			depth++
			if depth == 1 {
				namespace = tag.Name.Space
				if tag.Name.Local != "wsDr" || (namespace != blankDrawingNS && namespace != "http://purl.oclc.org/ooxml/drawingml/spreadsheetDrawing") {
					return data, nil
				}
			}
			if depth != 2 || tag.Name.Space != namespace || tag.Name.Local != "twoCellAnchor" {
				continue
			}
			for i, attr := range tag.Attr {
				if attr.Name.Space != "" || attr.Name.Local != "editAs" || attr.Value != "twoCell" {
					continue
				}
				first, end, err := blankEditAsRange(data[begin:decoder.InputOffset()], i)
				if err != nil {
					return nil, err
				}
				out.Write(data[copied : begin+first])
				copied = begin + end
				break
			}
		case xml.EndElement:
			depth--
		}
	}
	if copied == 0 {
		return data, nil
	}
	out.Write(data[copied:])
	return out.Bytes(), nil
}

// Декодер уже проверил синтаксис. По номеру атрибута находим его кавычки:
// текст editAs может также встретиться в значении соседнего атрибута.
func blankEditAsRange(tag []byte, index int) (int, int, error) {
	offset := 0
	for i := 0; i <= index; i++ {
		open := bytes.IndexAny(tag, "\"'")
		if open < 0 {
			break
		}
		closeAt := bytes.IndexByte(tag[open+1:], tag[open])
		if closeAt < 0 {
			break
		}
		width := open + closeAt + 2
		if i == index {
			if first := bytes.LastIndex(tag[:open], []byte("editAs")); first >= 0 {
				return offset + first, offset + width, nil
			}
		}
		offset += width
		tag = tag[width:]
	}
	return 0, 0, fmt.Errorf("не найден режим привязки рисунка")
}
