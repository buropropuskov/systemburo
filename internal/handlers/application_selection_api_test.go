package handlers_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"systemburo/internal/export"
	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

func TestApplicationSelectionAPI(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	owner := testutil.RegisterAndLogin(t, e, "pick_sender", "password123", 1, td.OrgID, td.CompanyID)
	testutil.RegisterUser(t, e, "pick_reader", "password123", 1, td.OrgID, td.CompanyID)
	grantExport(t, db, "pick_reader")
	reader, _ := testutil.LoginUser(t, e, "pick_reader", "password123")
	ownerID := userIDByName(t, db, "pick_sender")
	readerID := userIDByName(t, db, "pick_reader")

	in := seedUniqueAttachment(t, db, "items", "pick_in", "Ввоз")
	out := seedUniqueAttachment(t, db, "items", "pick_out", "Вывоз")
	app := seedAttachableApp(t, db, td.OrgID, ownerID, "PICK-001", "Согласование", "В работе")
	sent := time.Date(2026, 10, 8, 7, 0, 0, 0, time.UTC)
	require.NoError(t, db.Model(&models.Application{}).Where("id = ?", app).Update("sending_datetime", sent).Error)
	require.NoError(t, db.Create(&models.ApplicationViewer{ApplicationID: app, UserID: readerID}).Error)
	attach := func(kind int, name string, forwarded bool) int {
		t.Helper()
		att := models.Attachment{
			ApplicationID: &app, AttachmentType: "items", UniqueAttachmentID: &kind,
			AttachmentName: &name, AttachmentDisplayName: &name,
		}
		require.NoError(t, db.Create(&att).Error)
		if forwarded {
			require.NoError(t, db.Create(&models.ForwardAttachment{
				ApplicationID: app, RecipientUserID: readerID, AttachmentID: att.ID, CreatedBy: &ownerID,
			}).Error)
		}
		return att.ID
	}
	first := attach(in, "Ввоз первый", true)
	second := attach(in, "Ввоз второй", true)
	hidden := attach(in, "Скрытый ввоз", false)
	filtered := attach(out, "Вывоз первый", true)
	path := fmt.Sprintf("/applications/export/selection?attachment_type_ids=%d", in)
	auth := testutil.AuthHeader(reader)
	preview := func(want ...int) string {
		t.Helper()
		rec := testutil.GET(t, e, path, auth)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.Contains(t, rec.Header().Get("Cache-Control"), "no-store")
		type data struct {
			Rows []struct {
				ID int `json:"attachment_id"`
			} `json:"rows"`
			Revision string `json:"revision"`
		}
		result := testutil.ParseResponse[data](t, rec)
		var got []int
		for _, row := range result.Rows {
			got = append(got, row.ID)
		}
		require.ElementsMatch(t, want, got)
		require.Regexp(t, `^[0-9a-f]{64}$`, result.Revision)
		return result.Revision
	}
	payload := func(revision string, ids ...int) string {
		t.Helper()
		body, err := json.Marshal(map[string]any{"attachment_ids": ids, "revision": revision, "with_stats": true})
		require.NoError(t, err)
		return string(body)
	}
	revision := preview(first, second)
	valid := payload(revision, second)
	// Доступ к собственной заявке сам по себе не даёт права на выгрузку.
	require.Equal(t, http.StatusForbidden, testutil.GET(t, e, path, testutil.AuthHeader(owner)).Code)
	require.Equal(t, http.StatusForbidden, testutil.POST(t, e, path, valid, testutil.AuthHeader(owner)).Code)

	tooMany := make([]int, 10001)
	for i := range tooMany {
		tooMany[i] = i + 1
	}
	for _, invalid := range []string{
		payload(revision, 0), payload(revision, -1), payload(revision, first, first),
		payload(revision, []int{}...), payload(revision, tooMany...), payload("", first),
		`{"attachment_ids":[1]}`, valid + ` {}`,
		strings.TrimSuffix(valid, "}") + `,"extra":1}`,
		strings.TrimSuffix(valid, "}") + `,"with_stats":false}`,
	} {
		rec := testutil.POST(t, e, path, invalid, auth)
		require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	}
	large := valid + strings.Repeat(" ", 256<<10)
	require.Equal(t, http.StatusRequestEntityTooLarge, testutil.POST(t, e, path, large, auth).Code)

	// Последующие изменения непересланной строки не влияют даже на версию видимого списка.
	update := db.Model(&models.Attachment{}).Where("id = ?", hidden).Updates(map[string]any{
		"attachment_name": "Скрытый изменён", "attachment_display_name": "Скрытый изменён",
	})
	require.NoError(t, update.Error)
	require.EqualValues(t, 1, update.RowsAffected)
	require.Equal(t, revision, preview(first, second))
	conflict := func(body string) string {
		t.Helper()
		rec := testutil.POST(t, e, path, body, auth)
		require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		require.Empty(t, rec.Header().Get("Content-Disposition"))
		require.NotContains(t, rec.Body.String(), "Скрытый")
		return rec.Body.String()
	}
	denied := conflict(payload(revision, first, hidden))
	require.JSONEq(t, denied, conflict(payload(revision, first, filtered)))

	// Из двух доступных ввозов отмечен только второй. Сверяем сам файл и его итог.
	rec := testutil.POST(t, e, path, valid, auth)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Contains(t, rec.Header().Get("Cache-Control"), "no-store")
	require.Contains(t, rec.Header().Get("Content-Type"), export.MIMEXLSX)
	require.Contains(t, rec.Header().Get("Content-Disposition"), "attachment;")
	book, err := excelize.OpenReader(bytes.NewReader(rec.Body.Bytes()))
	require.NoError(t, err)
	defer func() { _ = book.Close() }()
	require.Equal(t, []string{"Вложения", "Статистика"}, book.GetSheetList())
	details, err := book.GetRows("Вложения")
	require.NoError(t, err)
	require.Len(t, details, 4)
	require.Len(t, details[3], 7)
	require.Equal(t, "PICK-001", details[3][0])
	require.Equal(t, "08.10.2026 10:00", details[3][1])
	require.Equal(t, "Ввоз", details[3][3])
	require.Equal(t, "Ввоз второй", details[3][4])
	stats, err := book.GetRows("Статистика")
	require.NoError(t, err)
	require.Len(t, stats, 5)
	require.Equal(t, []string{"Всего", "1", "1", "1"}, stats[4])

	// Сначала меняется только содержимое. Затем выбранное вложение перестают пересылать.
	require.NoError(t, db.Model(&models.Application{}).Where("id = ?", app).Update("application_number", "PICK-002").Error)
	current := preview(first, second)
	require.NotEqual(t, revision, current)
	require.JSONEq(t, denied, conflict(valid))
	require.NoError(t, db.Where("recipient_user_id = ? AND attachment_id = ?", readerID, second).
		Delete(&models.ForwardAttachment{}).Error)
	after := preview(first)
	require.NotEqual(t, current, after)
	require.JSONEq(t, denied, conflict(payload(current, second)))
	require.JSONEq(t, denied, conflict(payload(after, first, second)))
}
