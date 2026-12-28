package handlers_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"systemburo/internal/handlers"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

type fileRetryFixture struct {
	e     *echo.Echo
	db    *gorm.DB
	dir   string
	token string
	owner int
	now   time.Time
}

func setupFileRetry(t *testing.T) fileRetryFixture {
	t.Helper()
	e, db, root, cleanup := testutil.SetupTestAppWithUploads(t)
	t.Cleanup(cleanup)
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	token := testutil.RegisterAndLogin(t, e, "retry_owner", "pass123", 1, td.OrgID, td.CompanyID)
	return fileRetryFixture{
		e: e, db: db, dir: filepath.Join(root, services.ApplicationFilesDir),
		token: token, owner: getUserID(t, db, "retry_owner"), now: time.Now().UTC(),
	}
}

type retryUploadPart struct{ name, content string }

func retryUploadRequest(t *testing.T, token, key string, files ...retryUploadPart) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for _, file := range files {
		part, err := writer.CreateFormFile("files", file.name)
		require.NoError(t, err)
		_, err = io.WriteString(part, file.content)
		require.NoError(t, err)
	}
	if key != "" {
		require.NoError(t, writer.WriteField("request_idempotency_key", key))
	}
	require.NoError(t, writer.Close())
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/applications/files", &body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)
	return req
}

func (f fileRetryFixture) upload(t *testing.T, key string, files ...retryUploadPart) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	f.e.ServeHTTP(rec, retryUploadRequest(t, f.token, key, files...))
	return rec
}

func retryUploadItems(t *testing.T, rec *httptest.ResponseRecorder, count int) []models.ApplicationFileItem {
	t.Helper()
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NotContains(t, rec.Body.String(), "stored_name")
	items := testutil.ParseResponse[[]models.ApplicationFileItem](t, rec)
	require.Len(t, items, count)
	return items
}

func requireUploadConflict(t *testing.T, rec *httptest.ResponseRecorder, key string, files ...retryUploadPart) {
	t.Helper()
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	var response handlers.Response
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &response))
	require.False(t, response.Success)
	require.Nil(t, response.Data)
	require.Nil(t, response.Meta)
	require.NotEmpty(t, response.Error)
	require.NotContains(t, rec.Body.String(), key)
	require.NotContains(t, rec.Body.String(), "stored_name")
	for _, file := range files {
		require.NotContains(t, response.Error, file.name)
		require.NotContains(t, response.Error, file.content)
	}
}

func (f fileRetryFixture) requireStorage(t *testing.T, rows, physical int) {
	t.Helper()
	var n int64
	require.NoError(t, f.db.Model(&models.ApplicationFile{}).Count(&n).Error)
	require.EqualValues(t, rows, n)
	require.NoError(t, f.db.Model(&models.ApplicationFileReservation{}).Count(&n).Error)
	require.Zero(t, n)
	entries, err := os.ReadDir(f.dir)
	require.NoError(t, err)
	require.Len(t, entries, physical)
}

// The request reaches the real handler, but no response bytes reach the caller.
type lostUploadReply struct {
	*httptest.ResponseRecorder
	attempted bool
}

func (w *lostUploadReply) Write([]byte) (int, error) {
	w.attempted = true
	return 0, io.ErrClosedPipe
}

func TestApplicationFiles_RetryLostReplyAtQuotaLimit(t *testing.T) {
	f := setupFileRetry(t)
	key := operationTestKey(f.now, "a")
	file := retryUploadPart{"last.pdf", "%PDF-1.4\nlast\n%%EOF"}
	// Only the new upload writes a file. The 49 existing rows fill the quota.
	existing := make([]models.ApplicationFile, 49)
	for i := range existing {
		name := fmt.Sprintf("prior-%d.pdf", i)
		existing[i] = models.ApplicationFile{UploadedBy: f.owner, FileName: name, StoredName: name, FileSize: 1}
	}
	require.NoError(t, f.db.Create(&existing).Error)
	lost := &lostUploadReply{ResponseRecorder: httptest.NewRecorder()}
	f.e.ServeHTTP(lost, retryUploadRequest(t, f.token, key, file))
	require.True(t, lost.attempted)
	require.Equal(t, http.StatusOK, lost.Code)
	require.Empty(t, lost.Body.Bytes())
	var stored models.ApplicationFile
	require.NoError(t, f.db.Where("uploaded_by = ? AND file_name = ? AND application_id IS NULL", f.owner, file.name).Take(&stored).Error)
	f.requireStorage(t, 50, 1)

	another := operationTestKey(f.now, "b")
	requireUploadConflict(t, f.upload(t, another, file), another, file)
	items := retryUploadItems(t, f.upload(t, key, file), 1)
	require.Equal(t, stored.ID, items[0].ID)
	var operation models.ApplicationOperation
	require.NoError(t, f.db.Where("owner_user_id = ? AND effective_user_id = ? AND scope = ? AND key = ?", f.owner, f.owner, "application.files", key).Take(&operation).Error)
	require.JSONEq(t, fmt.Sprintf("[%d]", stored.ID), string(operation.Result))
	require.Equal(t, file.name, items[0].FileName)
	require.EqualValues(t, len(file.content), items[0].FileSize)
	require.FileExists(t, filepath.Join(f.dir, stored.StoredName))
	f.requireStorage(t, 50, 1)
	usage := func() services.DraftQuotaUsage {
		t.Helper()
		rec := testutil.GET(t, f.e, "/applications/files/drafts?per_page=1", testutil.AuthHeader(f.token))
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		return testutil.ParseResponse[services.DraftFilesPage](t, rec).Usage
	}
	require.Equal(t, services.DraftQuotaUsage{SavedCount: 50, SavedBytes: int64(49 + len(file.content))}, usage())

	submitted := submitWithFiles(t, f.e, f.db, f.token, "retry", []int{stored.ID})
	require.Equal(t, http.StatusOK, submitted.Code, submitted.Body.String())
	requireUploadConflict(t, f.upload(t, key, file), key, file)
	require.Equal(t, services.DraftQuotaUsage{SavedCount: 49, SavedBytes: 49}, usage())
	f.requireStorage(t, 50, 1)
}

func TestApplicationFiles_RetryBatchIdentityAndMissingDraft(t *testing.T) {
	f := setupFileRetry(t)
	key := operationTestKey(f.now, "a")
	a := retryUploadPart{"first.pdf", "%PDF-1.4\nA\n%%EOF"}
	b := retryUploadPart{"second.pdf", "%PDF-1.4\nB\n%%EOF"}
	original := retryUploadItems(t, f.upload(t, key, a, b), 2)
	require.NotEqual(t, original[0].ID, original[1].ID)
	for _, tc := range []struct {
		name  string
		files []retryUploadPart
	}{
		{"count", []retryUploadPart{a}},
		{"filename", []retryUploadPart{{"other.pdf", a.content}, b}},
		{"same length different bytes", []retryUploadPart{{a.name, b.content}, b}},
		{"order", []retryUploadPart{b, a}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requireUploadConflict(t, f.upload(t, key, tc.files...), key, a, b)
			f.requireStorage(t, 2, 2)
		})
	}
	replayed := retryUploadItems(t, f.upload(t, key, a, b), 2)
	for i, file := range original {
		require.Equal(t, file.ID, replayed[i].ID)
		require.Equal(t, file.FileName, replayed[i].FileName)
	}
	deleted := testutil.DELETE(t, f.e, fmt.Sprintf("/applications/files/%d", original[1].ID), testutil.AuthHeader(f.token))
	require.Equal(t, http.StatusOK, deleted.Code, deleted.Body.String())
	requireUploadConflict(t, f.upload(t, key, a, b), key, a, b)
	f.requireStorage(t, 1, 1)
}

func TestApplicationFiles_RetryScopeAndLegacyClient(t *testing.T) {
	f := setupFileRetry(t)
	key := operationTestKey(f.now, "a")
	file := retryUploadPart{"same.pdf", "%PDF-1.4\nsame\n%%EOF"}
	first := retryUploadItems(t, f.upload(t, key, file), 1)[0]
	second := retryUploadItems(t, f.upload(t, operationTestKey(f.now, "b"), file), 1)[0]
	require.NotEqual(t, first.ID, second.ID)
	other := f
	other.token = testutil.RegisterAndLogin(t, f.e, "retry_other", "pass123", 1, 0, 0)
	separate := retryUploadItems(t, other.upload(t, key, file), 1)[0]
	require.NotEqual(t, first.ID, separate.ID)
	require.Equal(t, first.ID, retryUploadItems(t, f.upload(t, key, file), 1)[0].ID)
	var stored models.ApplicationFile
	require.NoError(t, f.db.First(&stored, separate.ID).Error)
	require.Equal(t, getUserID(t, f.db, "retry_other"), stored.UploadedBy)
	old := uploadDraftFile(t, f.e, f.token, file.name, []byte(file.content))
	again := uploadDraftFile(t, f.e, f.token, file.name, []byte(file.content))
	require.NotEqual(t, old.ID, again.ID)
	f.requireStorage(t, 5, 5)
}

func TestApplicationFiles_RetryConcurrentBatch(t *testing.T) {
	f := setupFileRetry(t)
	key := operationTestKey(f.now, "a")
	file := retryUploadPart{"parallel.pdf", "%PDF-1.4\nparallel\n%%EOF"}
	start := make(chan struct{})
	var workers sync.WaitGroup
	responses := []*httptest.ResponseRecorder{httptest.NewRecorder(), httptest.NewRecorder()}
	for _, rec := range responses {
		req := retryUploadRequest(t, f.token, key, file)
		workers.Go(func() {
			<-start
			f.e.ServeHTTP(rec, req)
		})
	}
	close(start)
	workers.Wait()
	var accepted []int
	for _, rec := range responses {
		if rec.Code == http.StatusConflict {
			requireUploadConflict(t, rec, key, file)
			require.Contains(t, rec.Body.String(), "Эти файлы уже загружаются")
		} else {
			accepted = append(accepted, retryUploadItems(t, rec, 1)[0].ID)
		}
	}
	require.NotEmpty(t, accepted)
	f.requireStorage(t, 1, 1)
	replay := retryUploadItems(t, f.upload(t, key, file), 1)[0]
	for _, id := range accepted {
		require.Equal(t, id, replay.ID)
	}
	f.requireStorage(t, 1, 1)
}
