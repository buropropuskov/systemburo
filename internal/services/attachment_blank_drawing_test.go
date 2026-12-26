package services

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"image"
	"image/png"
	"testing"

	"systemburo/internal/models"

	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

type blankDrawingMarker struct {
	Row    int `xml:"row"`
	RowOff int `xml:"rowOff"`
	Col    int `xml:"col"`
	ColOff int `xml:"colOff"`
}

type blankDrawingAnchor struct {
	Mode  string             `xml:"editAs,attr"`
	From  blankDrawingMarker `xml:"from"`
	To    blankDrawingMarker `xml:"to"`
	Chart *struct{}          `xml:"graphicFrame"`
	Pic   *struct{}          `xml:"pic"`
}

func blankTestAnchors(t *testing.T, f *excelize.File) []blankDrawingAnchor {
	t.Helper()
	raw, ok := f.Pkg.Load("xl/drawings/drawing1.xml")
	require.True(t, ok)
	var drawing struct {
		Anchors []blankDrawingAnchor `xml:"twoCellAnchor"`
	}
	require.NoError(t, xml.Unmarshal(raw.([]byte), &drawing))
	require.Len(t, drawing.Anchors, 6)
	return drawing.Anchors
}

func blankDrawingTemplate(t *testing.T, tall bool) []byte {
	t.Helper()
	f := excelize.NewFile()
	defer f.Close()
	sheet := f.GetSheetName(0)
	size, scale, margin := 9, uint(100), 0.75
	require.NoError(t, f.SetPageLayout(sheet, &excelize.PageLayoutOptions{Size: &size, AdjustTo: &scale}))
	require.NoError(t, f.SetPageMargins(sheet, &excelize.PageLayoutMarginsOptions{Top: &margin, Bottom: &margin}))
	require.NoError(t, f.SetCellStr(sheet, "B23", "Сотрудник"))
	require.NoError(t, f.SetCellStr(sheet, "A39", "Подпись"))
	for i := 1; i <= 42; i++ {
		require.NoError(t, f.SetRowHeight(sheet, i, 15))
	}
	if tall {
		require.NoError(t, f.SetRowHeight(sheet, 1, 230))
	}
	var img bytes.Buffer
	require.NoError(t, png.Encode(&img, image.NewRGBA(image.Rect(0, 0, 110, 43))))
	for _, p := range []struct{ cell, mode string }{
		{"F2", "twoCell"}, {"F38", "twoCell"}, {"F39", "twoCell"}, {"H39", ""}, {"J39", "absolute"},
	} {
		require.NoError(t, f.AddPictureFromBytes(sheet, p.cell, &excelize.Picture{
			Extension: ".png", File: img.Bytes(), Format: &excelize.GraphicOptions{Positioning: p.mode},
		}))
	}
	require.NoError(t, f.AddChart(sheet, "L2", &excelize.Chart{
		Type: excelize.Col, Series: []excelize.ChartSeries{{
			Name: "Sheet1!$B$23", Categories: "Sheet1!$B$24:$B$25", Values: "Sheet1!$A$24:$A$25",
		}},
	}))
	buf, err := f.WriteToBuffer()
	require.NoError(t, err)
	return buf.Bytes()
}

func TestRenderBlankDrawingBoundaries(t *testing.T) {
	tpl := models.AttachmentTemplate{
		ListStartRow: 24, ListEndRow: 38,
		Mappings: []models.AttachmentTemplateMapping{
			{CellRef: "A24", FieldPath: "employee.row_number", IsListField: true},
			{CellRef: "B24", FieldPath: "employee.last_name", IsListField: true},
		},
	}
	for _, tc := range []struct {
		count, repeats int
		tall           bool
	}{
		{15, 0, false}, {30, 1, false}, {60, 1, false}, {15, 1, true},
	} {
		t.Run(fmt.Sprintf("%d/repeats=%d", tc.count, tc.repeats), func(t *testing.T) {
			raw := blankDrawingTemplate(t, tc.tall)
			source, err := OpenSpreadsheet(raw)
			require.NoError(t, err)
			defer source.Close()
			want := blankTestAnchors(t, source)
			for i, row := range []int{2, 38, 39, 39, 39} {
				require.NotNil(t, want[i].Pic)
				require.Equal(t, row-1, want[i].From.Row)
				require.Greater(t, want[i].To.Row, want[i].From.Row)
				if i < 3 {
					require.Equal(t, "twoCell", want[i].Mode)
				}
			}
			require.Empty(t, want[3].Mode)
			require.Equal(t, "absolute", want[4].Mode)
			require.NotNil(t, want[5].Chart)
			original := bytes.Clone(raw)
			out, err := (&attachmentBlankService{}).renderBlank(raw, tpl, renderTestContext(tc.count))
			require.NoError(t, err)
			require.True(t, bytes.Equal(original, raw))
			book, err := OpenSpreadsheet(out)
			require.NoError(t, err)
			defer book.Close()
			shift := tc.count - 15 + tc.repeats
			sign, err := book.GetCellValue(book.GetSheetName(0), fmt.Sprintf("A%d", 39+shift))
			require.NoError(t, err)
			require.Equal(t, "Подпись", sign)
			if shift > 0 {
				for i := 0; i < 3; i++ {
					want[i].Mode = ""
				}
			}
			// Строка 38 над вставкой. Если добавилась только шапка,
			// она выше рисунка. Под таблицей оба угла идут за подписью.
			if tc.tall {
				want[1].From.Row += tc.repeats
			}
			want[1].To.Row += shift
			for _, i := range []int{2, 3} {
				want[i].From.Row += shift
				want[i].To.Row += shift
			}
			require.Equal(t, want, blankTestAnchors(t, book))
		})
	}
}

func TestNormalizeBlankAnchors(t *testing.T) {
	start := `<d:wsDr xmlns:d="` + blankDrawingNS + `" xmlns:e="urn:ext">`
	rest := `<d:twoCellAnchor editAs="oneCell"/><d:twoCellAnchor editAs="absolute"/><d:twoCellAnchor/>` +
		`<e:twoCellAnchor editAs="twoCell"/><d:twoCellAnchor e:editAs="twoCell"/><d:oneCellAnchor/>` +
		`<!-- editAs="twoCell" --></d:wsDr>`
	tag := `<d:twoCellAnchor e:note='editAs="twoCell"' `
	end := ` e:flag="ok"><d:pic/></d:twoCellAnchor>`
	got, err := normalizeBlankAnchors([]byte(start + tag + `editAs = 'two&#67;ell'` + end + rest))
	require.NoError(t, err)
	require.Equal(t, start+tag+end+rest, string(got))
	_, err = normalizeBlankAnchors([]byte(start + `<d:twoCellAnchor editAs="twoCell">`))
	require.Error(t, err)
}

func TestPrepareBlankDrawingUsesSheetRelationship(t *testing.T) {
	f := excelize.NewFile()
	defer f.Close()
	sheet := f.GetSheetName(0)
	id := f.WorkBook.Sheets.Sheet[0].ID
	f.Pkg.Store("xl/_rels/workbook.xml.rels", []byte(fmt.Sprintf(
		`<Relationships><Relationship Id="%s" Type="urn:test/worksheet" Target="/xl/worksheets/sheet7.xml"/></Relationships>`, id)))
	f.Pkg.Store("xl/worksheets/_rels/sheet7.xml.rels", []byte(`<Relationships>
		<Relationship Id="rId1" Type="urn:test/drawing" TargetMode="External" Target="../drawings/drawing1.xml"/>
		<Relationship Id="rId2" Type="urn:test/drawing" Target="../drawings/drawing9.xml"/>
	</Relationships>`))
	raw := `<wsDr xmlns="` + blankDrawingNS + `"><twoCellAnchor editAs="twoCell"/></wsDr>`
	f.Pkg.Store("xl/drawings/drawing1.xml", []byte(raw))
	f.Pkg.Store("xl/drawings/drawing9.xml", []byte(raw))
	require.NoError(t, prepareBlankDrawing(f, sheet))
	other, ok := f.Pkg.Load("xl/drawings/drawing1.xml")
	require.True(t, ok)
	require.Equal(t, []byte(raw), other)
	linked, ok := f.Pkg.Load("xl/drawings/drawing9.xml")
	require.True(t, ok)
	require.Equal(t, []byte(`<wsDr xmlns="`+blankDrawingNS+`"><twoCellAnchor /></wsDr>`), linked)
}
