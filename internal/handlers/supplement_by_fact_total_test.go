package handlers_test

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestSupplementByFact_TotalAcrossAdditions(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	author, token := suppAuthor(t, e, db, "supp_total_author", td.OrgID, td.CompanyID)
	approver, _ := suppAuthor(t, e, db, "supp_total_approver", td.OrgID, td.CompanyID)
	app := suppApp(t, db, td.OrgID, author, "SUPP-TOTAL", models.ConfirmationApproved, models.StatusProcessing)
	suppResponsible(t, db, app, approver, true, "approved")
	today := time.Now().In(time.FixedZone("MSK", 3*60*60)).Format("2006-01-02")
	first := suppAttachment(t, db, app, "cars", today)
	second := suppAttachment(t, db, app, "cars", today)
	table := seedCarsTable(t, db, "supp_total_pass", "Проезд")
	place := seedPlace(t, db, "Разгрузка")
	send := func(number string, expected int) {
		t.Helper()
		body := fmt.Sprintf(`{"comment":"Дополнение","additions":[
			{"attachment_id":%d,"vehicles":[{"car_number":"По факту","car_brand":"Фургон","unload_places":[%d],"passage_tables":[%d]}]},
			{"attachment_id":%d,"vehicles":[{"car_number":"%s","car_brand":"Пикап","unload_places":[%d],"passage_tables":[%d]}]}
		]}`, first, place, table, second, number, place, table)
		rec := testutil.POST(t, e, fmt.Sprintf("/applications/%d/supplements", app),
			withSupplementConfirmation(t, db, body), testutil.AuthHeader(token))
		require.Equal(t, expected, rec.Code, rec.Body.String())
		if expected == http.StatusBadRequest {
			require.Contains(t, rec.Body.String(), "только одна машина")
		}
	}
	count := func() int64 {
		t.Helper()
		var rows int64
		require.NoError(t, db.Raw("SELECT count(*) FROM cars WHERE attachment_id IN (?, ?)", first, second).Scan(&rows).Error)
		return rows
	}
	send("По факту", http.StatusBadRequest)
	require.Zero(t, count())
	send("X777XX777", http.StatusOK)
	require.EqualValues(t, 2, count())
}
