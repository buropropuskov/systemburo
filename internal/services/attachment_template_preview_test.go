package services

import (
	"github.com/stretchr/testify/require"
	"systemburo/internal/models"
	"testing"
)

func TestTemplatePreview(t *testing.T) {
	data, tpl := renderTestTemplate(t, nil)
	tpl.ItemsMaxListRows = 2
	for _, long := range []bool{false, true} {
		out, err := renderTemplateSample(tpl, data, "people", long)
		require.NoError(t, err)
		f, err := OpenSpreadsheet(out)
		require.NoError(t, err)
		rows, err := readImportList(f, &tpl, "people")
		require.NoError(t, err)
		want := 3
		if long {
			want = 71
		}
		require.Len(t, rows, want)
		require.NoError(t, f.Close())
	}
	require.Error(t, validateTemplateGeneration(tpl, []byte("invalid"), "people"))
}
func TestTemplatePreviewSampleLimits(t *testing.T) {
	for _, kind := range []string{"cars", "items", "people"} {
		c := sampleBlankContext(models.AttachmentTemplate{MaxListRows: 10000}, kind, true)
		_, n := listSource(c)
		require.Equal(t, 200, n)
	}
}
