package handlers_test

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestApplicationWorkAlternatives(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	const user = "work_alternatives"
	testutil.RegisterUser(t, e, user, "password123", 1, td.OrgID, td.CompanyID)
	grantExport(t, db, user)
	token, _ := testutil.LoginUser(t, e, user, "password123")
	auth := testutil.AuthHeader(token)
	owner := userIDByName(t, db, user)
	kind := seedUniqueAttachment(t, db, "people", "work_alternatives", "Работы")
	field := models.AttachmentCustomField{UniqueAttachmentID: kind, Label: "Наименование работ", IsActive: true}
	require.NoError(t, db.Create(&field).Error)

	type row struct {
		ID     int    `json:"attachment_id"`
		Title  string `json:"work_name"`
		Review bool   `json:"review"`
		Reason string `json:"review_reason"`
	}
	add := func(app int, title string) row {
		t.Helper()
		att := models.Attachment{ApplicationID: &app, AttachmentType: "people", UniqueAttachmentID: &kind}
		require.NoError(t, db.Create(&att).Error)
		require.NoError(t, db.Create(&models.AttachmentCustomValue{
			AttachmentID: att.ID, CustomFieldID: field.ID, Value: title,
		}).Error)
		return row{ID: att.ID, Title: title}
	}
	first := seedAttachableApp(t, db, td.OrgID, owner, "ALT-001", "Согласование", "В работе")
	second := seedAttachableApp(t, db, td.OrgID, owner, "ALT-002", "Согласование", "В работе")
	clean := add(first, "Чистка жироуловителя")
	replace := add(second, "Замена жироуловителя")
	typo := add(first, "Замеена жироуловителя")
	typo.Review = true
	add(second, "Чистка и замена фильтра")
	wash := add(first, "Чистка решётки")
	change := add(second, "Замена решётки")
	vent := add(first, "Чистка вентиляции")
	cancelled := add(second, "Чистка вентиляции отменена")
	adjective := add(first, "Отменённая чистка вентиляции")
	past := add(second, "Чистку вентиляции отменили")
	present := add(first, "Чистка вентиляции отменяется")
	otherCancelled := add(second, "Отмена чистки пола. Чистка вентиляции")
	review := func(r row) row {
		r.Review = true
		return r
	}

	check := func(t *testing.T, query string, exact bool, want ...row) {
		t.Helper()
		params := url.Values{
			"attachment_type_ids": {strconv.Itoa(kind)},
			"work_query":          {query},
			"work_mode":           {"any"},
		}
		if exact {
			params.Set("work_exact", "true")
		}
		list := testutil.GET(t, e, "/applications?per_page=20&"+params.Encode(), auth)
		require.Equal(t, http.StatusOK, list.Code, list.Body.String())
		apps := testutil.ParseResponse[[]struct {
			Matches []row `json:"matching_attachments"`
		}](t, list)
		var matches []row
		for _, app := range apps {
			require.NotEmpty(t, app.Matches)
			matches = append(matches, app.Matches...)
		}
		preview := testutil.GET(t, e, "/applications/export/selection?"+params.Encode(), auth)
		require.Equal(t, http.StatusOK, preview.Code, preview.Body.String())
		result := testutil.ParseResponse[struct {
			Rows []row `json:"rows"`
		}](t, preview)
		require.ElementsMatch(t, result.Rows, matches)
		for i, r := range result.Rows {
			require.Equal(t, r.Review, strings.TrimSpace(r.Reason) != "", r.Title)
			result.Rows[i].Reason = ""
		}
		require.ElementsMatch(t, want, result.Rows)
	}
	for _, query := range []string{
		"чистка или замена жироуловителя",
		"замена или чистка жироуловителя",
		"чистка жироуловителя или замена",
	} {
		t.Run(query, func(t *testing.T) {
			check(t, query, false, clean, replace, typo)
		})
	}
	t.Run("другой общий объект", func(t *testing.T) {
		check(t, "чистка решётки или замена", false, wash, change)
	})
	t.Run("отменённая работа требует ручного выбора", func(t *testing.T) {
		check(t, "Чистка вентиляции", false, vent, otherCancelled,
			review(cancelled), review(adjective), review(past), review(present))
	})
	t.Run("точная фраза сохраняет буквальные совпадения", func(t *testing.T) {
		check(t, "Чистка вентиляции", true, vent, otherCancelled, cancelled, adjective, present)
	})
}
