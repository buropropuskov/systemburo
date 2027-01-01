package handlers_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm/clause"
)

func TestAttachmentCustomFieldCreateRetry(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	admin := testutil.AuthHeader(testutil.RegisterAdmin(t, e, 0, 0))

	const key = "85cf150b-50ce-4793-9aea-b647a00bfe69"
	const otherKey = "fafa080f-6ba5-4971-a99d-26bdd3143769"
	const values = `"label":"Участок","placeholder":"Номер","sort_order":7,"is_required":true`
	const legacy = `{` + values + `}`
	const body = `{` + values + `,"create_request_id":"` + key + `"}`

	seed := func(t *testing.T, name string) int {
		t.Helper()
		return seedUniqueAttachment(t, db, "people", name, "Учебное вложение "+name)
	}
	base := func(uaID int) string {
		return "/attachments/" + itoa(uaID)
	}
	post := func(t *testing.T, uaID int, payload string) *httptest.ResponseRecorder {
		t.Helper()
		return testutil.POST(t, e, base(uaID)+"/custom-fields", payload, admin)
	}
	checkResponse := func(t *testing.T, rec *httptest.ResponseRecorder, status int) {
		t.Helper()
		require.Equal(t, status, rec.Code, rec.Body.String())
		require.NotContains(t, rec.Body.String(), "create_request_id")
		require.NotContains(t, rec.Body.String(), key)
		require.NotContains(t, rec.Body.String(), otherKey)
	}
	createdID := func(t *testing.T, rec *httptest.ResponseRecorder, uaID int) int {
		t.Helper()
		checkResponse(t, rec, http.StatusCreated)
		f := testutil.ParseResponse[models.AttachmentCustomField](t, rec)
		require.Positive(t, f.ID)
		require.Equal(t, uaID, f.UniqueAttachmentID)
		require.True(t, f.IsActive)
		return f.ID
	}
	checkRows := func(t *testing.T, uaID, expected int) {
		t.Helper()
		var count int64
		require.NoError(t, db.Model(&models.AttachmentCustomField{}).
			Where("unique_attachment_id = ?", uaID).Count(&count).Error)
		require.Equal(t, int64(expected), count)
	}

	t.Run("lost response and reopen", func(t *testing.T) {
		uaID := seed(t, "retry_lost")
		first := post(t, uaID, body)
		// Клиент повторяет исходный POST, ещё не получив ID первой записи.
		retry := post(t, uaID, body)
		id := createdID(t, first, uaID)
		require.Equal(t, id, createdID(t, retry, uaID))
		checkRows(t, uaID, 1)

		list := testutil.GET(t, e, base(uaID)+"/custom-fields", admin)
		checkResponse(t, list, http.StatusOK)
		fields := testutil.ParseResponse[[]models.AttachmentCustomField](t, list)
		require.Len(t, fields, 1)
		require.Equal(t, id, fields[0].ID)

		config := testutil.GET(t, e, base(uaID)+"/field-config", admin)
		checkResponse(t, config, http.StatusOK)
		reopened := testutil.ParseResponse[models.FieldConfigResponse](t, config)
		require.Len(t, reopened.Custom, 1)
		require.Equal(t, id, reopened.Custom[0].ID)
	})

	t.Run("same label and independent requests", func(t *testing.T) {
		uaID := seed(t, "retry_first")
		otherID := seed(t, "retry_other")
		first := createdID(t, post(t, uaID, body), uaID)
		another := strings.Replace(body, key, otherKey, 1)
		second := createdID(t, post(t, uaID, another), uaID)
		require.NotEqual(t, first, second)
		require.Equal(t, second, createdID(t, post(t, uaID, another), uaID))
		require.NotEqual(t, first, createdID(t, post(t, otherID, body), otherID))
		require.Equal(t, first, createdID(t, post(t, uaID, body), uaID))
		checkRows(t, uaID, 2)
		checkRows(t, otherID, 1)
	})

	t.Run("without request ID", func(t *testing.T) {
		uaID := seed(t, "retry_legacy")
		first := createdID(t, post(t, uaID, legacy), uaID)
		second := createdID(t, post(t, uaID, legacy), uaID)
		require.NotEqual(t, first, second)
		checkRows(t, uaID, 2)
	})

	t.Run("invalid request ID", func(t *testing.T) {
		uaID := seed(t, "retry_invalid")
		checkResponse(t, post(t, uaID, strings.Replace(body, key, "invalid", 1)), http.StatusBadRequest)
		checkRows(t, uaID, 0)
	})

	t.Run("empty and omitted placeholder", func(t *testing.T) {
		uaID := seed(t, "retry_placeholder")
		omitted := strings.Replace(body, `"placeholder":"Номер",`, "", 1)
		empty := strings.Replace(body, "Номер", "", 1)
		id := createdID(t, post(t, uaID, omitted), uaID)
		require.Equal(t, id, createdID(t, post(t, uaID, empty), uaID))
		checkResponse(t, post(t, uaID, body), http.StatusConflict)
		checkRows(t, uaID, 1)
	})

	t.Run("conflicting payload preserves original field", func(t *testing.T) {
		uaID := seed(t, "retry_conflict")
		id := createdID(t, post(t, uaID, body), uaID)
		for _, changed := range []string{
			strings.Replace(body, "Участок", "Секция", 1),
			strings.Replace(body, "Номер", "Код", 1),
			strings.Replace(body, `"sort_order":7`, `"sort_order":8`, 1),
			strings.Replace(body, `"is_required":true`, `"is_required":false`, 1),
		} {
			checkResponse(t, post(t, uaID, changed), http.StatusConflict)
		}
		checkRows(t, uaID, 1)
		var stored models.AttachmentCustomField
		require.NoError(t, db.First(&stored, id).Error)
		require.Equal(t, "Участок", stored.Label)
		require.NotNil(t, stored.Placeholder)
		require.Equal(t, "Номер", *stored.Placeholder)
		require.Equal(t, 7, stored.SortOrder)
		require.True(t, stored.IsRequired)
		require.Equal(t, id, createdID(t, post(t, uaID, body), uaID))
	})

	t.Run("retry after edit in another window", func(t *testing.T) {
		uaID := seed(t, "retry_edit")
		id := createdID(t, post(t, uaID, body), uaID)
		updated := strings.Replace(legacy, "Участок", "Секция", 1)
		edit := testutil.PUT(t, e, "/attachments/custom-fields/"+itoa(id), updated, admin)
		checkResponse(t, edit, http.StatusOK)
		checkResponse(t, post(t, uaID, body), http.StatusConflict)
		checkRows(t, uaID, 1)
		var stored models.AttachmentCustomField
		require.NoError(t, db.First(&stored, id).Error)
		require.Equal(t, "Секция", stored.Label)
	})

	t.Run("archived field keeps request ID", func(t *testing.T) {
		uaID := seed(t, "retry_archive")
		id := createdID(t, post(t, uaID, body), uaID)
		del := testutil.DELETE(t, e, "/attachments/custom-fields/"+itoa(id), admin)
		checkResponse(t, del, http.StatusOK)
		checkResponse(t, post(t, uaID, body), http.StatusConflict)
		checkRows(t, uaID, 1)
		var archived models.AttachmentCustomField
		require.NoError(t, db.Where("create_request_id = ?", key).First(&archived, id).Error)
		require.False(t, archived.IsActive)

		// PostgreSQL должен отклонить дубль даже в обход проверки сервиса.
		result := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&models.AttachmentCustomField{
			UniqueAttachmentID: uaID,
			CreateRequestID:    archived.CreateRequestID,
			Label:              "Новое поле",
			IsActive:           true,
		})
		require.NoError(t, result.Error)
		require.Zero(t, result.RowsAffected)
	})

	t.Run("concurrent retries", func(t *testing.T) {
		uaID := seed(t, "retry_parallel")
		start := make(chan struct{})
		var workers sync.WaitGroup
		responses := make([]*httptest.ResponseRecorder, 4)
		for i := range responses {
			workers.Go(func() {
				<-start
				responses[i] = post(t, uaID, body)
			})
		}
		close(start)
		workers.Wait()
		id := createdID(t, responses[0], uaID)
		for _, rec := range responses[1:] {
			require.Equal(t, id, createdID(t, rec, uaID))
		}
		checkRows(t, uaID, 1)
	})
}
