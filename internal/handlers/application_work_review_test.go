package handlers_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

func TestApplicationWorkReview(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	const user = "work_review_sender"
	testutil.RegisterUser(t, e, user, "password123", 1, td.OrgID, td.CompanyID)
	grantExport(t, db, user)
	token, _ := testutil.LoginUser(t, e, user, "password123")
	auth := testutil.AuthHeader(token)
	owner := userIDByName(t, db, user)
	kind := seedUniqueAttachment(t, db, "people", "work_review", "Работы")
	field := models.AttachmentCustomField{UniqueAttachmentID: kind, Label: "Наименование работ", IsActive: true}
	require.NoError(t, db.Create(&field).Error)

	type row struct {
		ID     int    `json:"attachment_id"`
		Title  string `json:"work_name"`
		Review bool   `json:"review"`
		Reason string `json:"review_reason"`
	}
	add := func(app int, title string, review bool) row {
		t.Helper()
		att := models.Attachment{ApplicationID: &app, AttachmentType: "people", UniqueAttachmentID: &kind}
		require.NoError(t, db.Create(&att).Error)
		require.NoError(t, db.Create(&models.AttachmentCustomValue{
			AttachmentID: att.ID, CustomFieldID: field.ID, Value: title,
		}).Error)
		return row{ID: att.ID, Title: title, Review: review}
	}
	mixed := seedAttachableApp(t, db, td.OrgID, owner, "WORK-001", "Согласование", "В работе")
	other := seedAttachableApp(t, db, td.OrgID, owner, "WORK-002", "Согласование", "В работе")
	kitchen := add(mixed, "Чистка вентканалов на кухне", false)
	denied := add(mixed, "Чистка вентканала не предусмотрена", true)
	floor := add(other, "Вентканал. Чистка пола рядом с решёткой", true)
	add(other, "Монтаж вентканала", false)
	panel := add(mixed, "Замена ГРЩ 17", false)
	add(other, "Замена ГРЩ 170", false)

	const path = "/applications/export/selection?"
	check := func(query string, want ...row) (string, string) {
		t.Helper()
		params := url.Values{
			"attachment_type_ids": {strconv.Itoa(kind)},
			"work_query":          {query},
			"work_mode":           {"any"},
		}.Encode()
		preview := testutil.GET(t, e, path+params, auth)
		require.Equal(t, http.StatusOK, preview.Code, preview.Body.String())
		result := testutil.ParseResponse[struct {
			Rows     []row  `json:"rows"`
			Revision string `json:"revision"`
		}](t, preview)
		list := testutil.GET(t, e, "/applications?per_page=20&"+params, auth)
		require.Equal(t, http.StatusOK, list.Code, list.Body.String())
		apps := testutil.ParseResponse[[]struct {
			Matches []row `json:"matching_attachments"`
		}](t, list)
		var matches []row
		for _, app := range apps {
			require.NotEmpty(t, app.Matches)
			matches = append(matches, app.Matches...)
		}
		require.ElementsMatch(t, result.Rows, matches, query)
		for i, r := range result.Rows {
			require.Equal(t, r.Review, strings.TrimSpace(r.Reason) != "", r.Title)
			result.Rows[i].Reason = ""
		}
		require.ElementsMatch(t, want, result.Rows, query)
		return path + params, result.Revision
	}
	check("ГРЩ 17", panel)
	check("Чистка вентиляции", kitchen, denied, floor)
	endpoint, revision := check("Чистка вентканала", kitchen, denied, floor)

	// Два вложения одной заявки могут попасть в реестр с разными отметками.
	export := func(ids []int, want [][]string, totals []string) {
		t.Helper()
		body, err := json.Marshal(map[string]any{"attachment_ids": ids, "revision": revision, "with_stats": true})
		require.NoError(t, err)
		rec := testutil.POST(t, e, endpoint, string(body), auth)
		require.Equal(t, http.StatusOK, rec.Code)
		book, err := excelize.OpenReader(bytes.NewReader(rec.Body.Bytes()))
		require.NoError(t, err)
		defer func() { _ = book.Close() }()
		details, err := book.GetRows("Вложения")
		require.NoError(t, err)
		require.Len(t, details, 3+len(want))
		var got [][]string
		for _, cells := range details[3:] {
			require.Len(t, cells, 7)
			got = append(got, []string{cells[0], cells[5], cells[6]})
		}
		require.ElementsMatch(t, want, got)
		stats, err := book.GetRows("Статистика")
		require.NoError(t, err)
		require.Len(t, stats, 5)
		require.Equal(t, totals, stats[4])
	}
	auto := []string{"WORK-001", kitchen.Title, "Нет"}
	export([]int{kitchen.ID}, [][]string{auto}, []string{"Всего", "1", "1", "1"})
	export([]int{kitchen.ID, denied.ID, floor.ID}, [][]string{
		auto, {"WORK-001", denied.Title, "Да"}, {"WORK-002", floor.Title, "Да"},
	}, []string{"Всего", "2", "3", "3"})
}
