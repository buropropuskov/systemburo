package handlers_test

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"systemburo/internal/export"
	"systemburo/internal/handlers"
	"systemburo/internal/models"
	"systemburo/internal/services"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
)

type templateVersionStub struct {
	services.AttachmentTemplateService
	saved, previewed bool
	id, userID       int
	file             *multipart.FileHeader
	config           models.TemplateVersionRequest
	long             bool
}

func (s *templateVersionStub) SaveVersion(_ context.Context, id int, file *multipart.FileHeader, config models.TemplateVersionRequest, userID int) (*models.AttachmentTemplate, error) {
	s.saved, s.id, s.userID, s.file, s.config = true, id, userID, file, config
	return &models.AttachmentTemplate{ID: 31, UniqueAttachmentID: id}, nil
}

func (s *templateVersionStub) PreviewVersion(_ context.Context, id int, file *multipart.FileHeader, config models.TemplateVersionRequest, long bool) ([]byte, error) {
	s.previewed, s.id, s.file, s.config, s.long = true, id, file, config, long
	return []byte("PK\x03\x04preview"), nil
}

func templateVersionContext(t *testing.T, configs []string, long string, files ...string) (*echo.Context, *httptest.ResponseRecorder) {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for _, config := range configs {
		require.NoError(t, writer.WriteField("config", config))
	}
	if long != "" {
		require.NoError(t, writer.WriteField("long", long))
	}
	for _, name := range files {
		part, err := writer.CreateFormFile("file", name)
		require.NoError(t, err)
		_, err = part.Write([]byte("PK\x03\x04file"))
		require.NoError(t, err)
	}
	require.NoError(t, writer.Close())
	req := httptest.NewRequest(http.MethodPost, "/", &body)
	req.Header.Set(echo.HeaderContentType, writer.FormDataContentType())
	rec := httptest.NewRecorder()
	c := echo.New().NewContext(req, rec)
	c.SetPathValues(echo.PathValues{{Name: "id", Value: "17"}})
	c.Set("user_id", 9)
	t.Cleanup(func() {
		if req.MultipartForm != nil {
			require.NoError(t, req.MultipartForm.RemoveAll())
		}
	})
	return c, rec
}

func TestAttachmentTemplateVersionHTTP(t *testing.T) {
	t.Run("save from source without upload", func(t *testing.T) {
		svc := &templateVersionStub{}
		h := handlers.NewAttachmentTemplateHandler(svc, nil)
		c, rec := templateVersionContext(t, []string{`{"source_id":4,"activate":true,"expected_active_id":0}`}, "")
		require.NoError(t, h.SaveVersion(c))
		require.True(t, svc.saved)
		require.False(t, svc.previewed)
		require.Equal(t, 17, svc.id)
		require.Equal(t, 9, svc.userID)
		require.Nil(t, svc.file)
		require.Equal(t, 4, svc.config.SourceID)
		require.True(t, svc.config.Activate)
		require.NotNil(t, svc.config.ExpectedActiveID)
		require.Zero(t, *svc.config.ExpectedActiveID)
		require.Equal(t, http.StatusOK, rec.Code)
		var result struct {
			Success bool                      `json:"success"`
			Data    models.AttachmentTemplate `json:"data"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &result))
		require.True(t, result.Success)
		require.Equal(t, 31, result.Data.ID)
	})
	t.Run("preview upload without save", func(t *testing.T) {
		svc := &templateVersionStub{}
		h := handlers.NewAttachmentTemplateHandler(svc, nil)
		c, rec := templateVersionContext(t, []string{`{"list_start_row":6}`}, "true", "blank.XLSX")
		require.NoError(t, h.PreviewVersion(c))
		require.True(t, svc.previewed)
		require.False(t, svc.saved)
		require.Equal(t, 17, svc.id)
		require.True(t, svc.long)
		require.Equal(t, 6, svc.config.ListStartRow)
		require.NotNil(t, svc.file)
		require.Equal(t, "blank.XLSX", svc.file.Filename)
		require.Equal(t, http.StatusOK, rec.Code)
		require.Equal(t, "no-store", rec.Header().Get(echo.HeaderCacheControl))
		require.Equal(t, export.MIMEXLSX, rec.Header().Get(echo.HeaderContentType))
		require.Contains(t, rec.Header().Get(echo.HeaderContentDisposition), "preview.xlsx")
		require.Equal(t, "PK\x03\x04preview", rec.Body.String())
	})
}

func TestAttachmentTemplateVersionInvalidInput(t *testing.T) {
	for _, tc := range []struct {
		name    string
		configs []string
		long    string
		files   []string
		status  int
	}{
		{"missing config", nil, "", nil, http.StatusBadRequest},
		{"duplicate config", []string{"{}", "{}"}, "", nil, http.StatusBadRequest},
		{"invalid JSON", []string{"{"}, "", nil, http.StatusBadRequest},
		{"null", []string{"null"}, "", nil, http.StatusBadRequest},
		{"large config", []string{strings.Repeat(" ", 1<<20) + "{}"}, "", nil, http.StatusRequestEntityTooLarge},
		{"invalid flag", []string{"{}"}, "yes", nil, http.StatusBadRequest},
		{"wrong extension", []string{"{}"}, "", []string{"blank.pdf"}, http.StatusBadRequest},
		{"duplicate upload", []string{"{}"}, "", []string{"a.xlsx", "b.xlsx"}, http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc := &templateVersionStub{}
			h := handlers.NewAttachmentTemplateHandler(svc, nil)
			c, _ := templateVersionContext(t, tc.configs, tc.long, tc.files...)
			var httpErr *echo.HTTPError
			require.ErrorAs(t, h.PreviewVersion(c), &httpErr)
			require.Equal(t, tc.status, httpErr.Code)
			require.False(t, svc.saved || svc.previewed)
		})
	}
}
