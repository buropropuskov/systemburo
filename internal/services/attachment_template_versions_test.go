package services_test

import (
	"bytes"
	"fmt"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

func versionWorkbook(t *testing.T) (*multipart.FileHeader, []byte) {
	t.Helper()
	book := excelize.NewFile()
	require.NoError(t, book.SetCellValue("Sheet1", "A2", "Список"))
	require.NoError(t, book.SetCellValue("Sheet1", "A5", ""))
	require.NoError(t, book.SetCellValue("Sheet1", "A7", "Имущество"))
	require.NoError(t, book.SetCellValue("Sheet1", "A9", ""))
	require.NoError(t, book.SetCellValue("Sheet1", "A10", "Подпись"))
	data, err := book.WriteToBuffer()
	require.NoError(t, err)
	require.NoError(t, book.Close())

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", "Бланк.xlsx")
	require.NoError(t, err)
	_, err = part.Write(data.Bytes())
	require.NoError(t, err)
	require.NoError(t, writer.Close())
	form, err := multipart.NewReader(&body, writer.Boundary()).ReadForm(1 << 20)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, form.RemoveAll()) })
	return form.File["file"][0], data.Bytes()
}

func TestAttachmentTemplateVersions(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	ua := models.UniqueAttachment{AttachmentType: "people"}
	other := models.UniqueAttachment{AttachmentType: "people"}
	require.NoError(t, db.Create(&ua).Error)
	require.NoError(t, db.Create(&other).Error)

	dir := t.TempDir()
	svc := services.NewAttachmentTemplateService(db, dir, 1<<20)
	ctx := t.Context()
	file, original := versionWorkbook(t)
	req := models.TemplateVersionRequest{
		ListStartRow: 3, ListEndRow: 5, ItemsMaxListRows: 2,
		Mappings: []models.MappingInput{
			{CellRef: "a1", FieldPath: "application.organization"},
			{CellRef: "A1", FieldPath: "application.company"},
			{CellRef: "A3", FieldPath: "employee.last_name", IsListField: true},
			{CellRef: "A8", FieldPath: "item.name", IsListField: true},
		},
	}
	draft, err := svc.SaveVersion(ctx, ua.ID, file, req, 1)
	require.NoError(t, err)
	require.True(t, draft.IsDraft)
	require.False(t, draft.IsActive)
	_, err = svc.Get(ctx, ua.ID)
	require.Error(t, err)
	saved, err := svc.GetByID(ctx, draft.ID)
	require.NoError(t, err)
	require.False(t, saved.IsActive)
	require.True(t, saved.IsDraft)
	require.Equal(t, 3, saved.MaxListRows)
	require.Equal(t, 8, saved.ItemsListStartRow)
	require.Equal(t, 9, saved.ItemsListEndRow)
	require.NotNil(t, saved.ConcatSeparator)
	require.Empty(t, *saved.ConcatSeparator)
	require.Len(t, saved.Mappings, 4)
	require.Equal(t, "A1", saved.Mappings[0].CellRef)
	for i, m := range req.Mappings {
		require.Equal(t, m.FieldPath, saved.Mappings[i].FieldPath)
	}

	req.SourceID = draft.ID
	_, err = svc.SaveVersion(ctx, other.ID, nil, req, 1)
	var failure *echo.HTTPError
	require.ErrorAs(t, err, &failure)
	require.Equal(t, http.StatusNotFound, failure.Code)
	_, err = svc.SaveVersion(ctx, ua.ID, file, req, 1)
	require.Error(t, err)
	require.Error(t, svc.SetActive(ctx, other.ID, draft.ID))

	req.Activate = true
	_, err = svc.SaveVersion(ctx, ua.ID, nil, req, 1)
	require.Error(t, err)
	zero := 0
	req.ExpectedActiveID = &zero
	req.ConcatSeparator = " / "
	// Два редактора одновременно публикуют первую версию из одного черновика.
	type result struct {
		version *models.AttachmentTemplate
		err     error
	}
	start := make(chan struct{})
	results := make(chan result, 2)
	for range 2 {
		go func(config models.TemplateVersionRequest) {
			<-start
			version, err := svc.SaveVersion(ctx, ua.ID, nil, config, 1)
			results <- result{version, err}
		}(req)
	}
	close(start)
	first, second := <-results, <-results
	if first.err != nil {
		first, second = second, first
	}
	require.NoError(t, first.err)
	require.ErrorAs(t, second.err, &failure)
	require.Equal(t, http.StatusConflict, failure.Code)
	active := first.version
	require.True(t, active.IsActive)
	require.False(t, active.IsDraft)
	require.NotNil(t, active.ConcatSeparator)
	require.Equal(t, " / ", *active.ConcatSeparator)
	require.NotEqual(t, draft.ID, active.ID)
	require.NotEqual(t, draft.FilePath, active.FilePath)
	require.Equal(t, file.Filename, active.OriginalFileName)
	data, err := os.ReadFile(active.FilePath)
	require.NoError(t, err)
	require.Equal(t, original, data)

	// Отклонённая попытка не оставляет лишнюю версию или файл.
	files, err := os.ReadDir(filepath.Join(dir, "templates"))
	require.NoError(t, err)
	require.Len(t, files, 2)
	versions, err := svc.ListTemplates(ctx, ua.ID)
	require.NoError(t, err)
	require.Len(t, versions, 2)

	req.Activate = false
	req.Mappings = []models.MappingInput{}
	req.ItemsMaxListRows = 0
	empty, err := svc.SaveVersion(ctx, ua.ID, nil, req, 1)
	require.NoError(t, err)
	require.Error(t, svc.SetActive(ctx, ua.ID, empty.ID))
	current, err := svc.Get(ctx, ua.ID)
	require.NoError(t, err)
	require.Equal(t, active.ID, current.ID)
	require.NoError(t, svc.SetActive(ctx, ua.ID, draft.ID))
	current, err = svc.Get(ctx, ua.ID)
	require.NoError(t, err)
	require.Equal(t, draft.ID, current.ID)
	require.False(t, current.IsDraft)
	require.NoError(t, svc.DeactivateAll(ctx, ua.ID))
	_, err = svc.Get(ctx, ua.ID)
	require.Error(t, err)
	require.FileExists(t, draft.FilePath)
	require.FileExists(t, active.FilePath)
	require.NoError(t, svc.SetActive(ctx, ua.ID, active.ID))
	require.NoError(t, svc.DeleteByID(ctx, draft.ID))
	require.NoFileExists(t, draft.FilePath)
	require.FileExists(t, active.FilePath)
	require.NoError(t, svc.DeleteByID(ctx, active.ID))
	_, err = svc.Get(ctx, ua.ID)
	require.Error(t, err)
	require.FileExists(t, empty.FilePath)
}

func TestTemplateVersionValidation(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	ua := models.UniqueAttachment{AttachmentType: "people"}
	require.NoError(t, db.Create(&ua).Error)
	svc := services.NewAttachmentTemplateService(db, t.TempDir(), 1<<20)
	file, _ := versionWorkbook(t)
	for _, tc := range []struct {
		name string
		edit func(*models.TemplateVersionRequest)
	}{
		{"reverse", func(r *models.TemplateVersionRequest) { r.ListEndRow = 2 }},
		{"too many rows", func(r *models.TemplateVersionRequest) { r.MaxListRows = 4 }},
		{"negative rows", func(r *models.TemplateVersionRequest) { r.ItemsMaxListRows = -1 }},
		{"overlap", func(r *models.TemplateVersionRequest) { r.Mappings[1].CellRef = "B5" }},
		{"missing items", func(r *models.TemplateVersionRequest) { r.Mappings = r.Mappings[:1] }},
		{"missing table", func(r *models.TemplateVersionRequest) { r.ItemsMaxListRows = 0 }},
		{"address", func(r *models.TemplateVersionRequest) { r.Mappings[0].CellRef = "A0" }},
		{"outside", func(r *models.TemplateVersionRequest) { r.Mappings[0].CellRef = "A2" }},
		{"column", func(r *models.TemplateVersionRequest) { r.Mappings[0].CellRef = "IW3" }},
		{"overflow", func(r *models.TemplateVersionRequest) { r.Mappings[1].CellRef = "A10000" }},
		{"list flag", func(r *models.TemplateVersionRequest) { r.Mappings[0].IsListField = false }},
		{"foreign list", func(r *models.TemplateVersionRequest) { r.Mappings[0].FieldPath = "car.car_number" }},
		{"unknown", func(r *models.TemplateVersionRequest) { r.Mappings[0].FieldPath = "employee.unknown" }},
		{"duplicate", func(r *models.TemplateVersionRequest) { r.Mappings = append(r.Mappings, r.Mappings[0]) }},
		{"separator", func(r *models.TemplateVersionRequest) { r.ConcatSeparator = strings.Repeat("я", 21) }},
		{"overwrite", func(r *models.TemplateVersionRequest) {
			r.Mappings = append(r.Mappings, models.MappingInput{CellRef: "A4", FieldPath: "application.company"})
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := models.TemplateVersionRequest{
				ListStartRow: 3, ListEndRow: 5, ItemsMaxListRows: 2,
				Mappings: []models.MappingInput{
					{CellRef: "A3", FieldPath: "employee.last_name", IsListField: true},
					{CellRef: "A8", FieldPath: "item.name", IsListField: true},
				},
			}
			tc.edit(&req)
			_, err := svc.SaveVersion(t.Context(), ua.ID, file, req, 1)
			var failure *echo.HTTPError
			require.ErrorAs(t, err, &failure)
			require.Equal(t, http.StatusBadRequest, failure.Code)
		})
	}
	versions, err := svc.ListTemplates(t.Context(), ua.ID)
	require.NoError(t, err)
	require.Empty(t, versions)

	// Дополнительное поле допустимо только для своего типа вложения.
	other := models.UniqueAttachment{AttachmentType: "people"}
	require.NoError(t, db.Create(&other).Error)
	field := models.AttachmentCustomField{UniqueAttachmentID: ua.ID, Label: "Основание"}
	require.NoError(t, db.Create(&field).Error)
	req := models.TemplateVersionRequest{
		ListStartRow: 3, ListEndRow: 5,
		Mappings: []models.MappingInput{{CellRef: "IV10000", FieldPath: fmt.Sprintf("custom.%d", field.ID)}},
	}
	_, err = svc.SaveVersion(t.Context(), other.ID, file, req, 1)
	require.Error(t, err)
	draft, err := svc.SaveVersion(t.Context(), ua.ID, file, req, 1)
	require.NoError(t, err)
	require.NoError(t, svc.DeleteCustomField(t.Context(), field.ID))
	require.Error(t, svc.SetActive(t.Context(), ua.ID, draft.ID))
}
