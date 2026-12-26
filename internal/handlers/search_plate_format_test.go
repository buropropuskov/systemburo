package handlers_test

import (
	"fmt"
	"net/http"
	"net/url"
	"testing"
	"time"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestSearchPlateFormatAcrossApplicationsTablesAndGlobal(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	const owner = "plate_owner"
	const viewer = "plate_viewer"
	for _, name := range []string{owner, viewer} {
		testutil.RegisterUser(t, e, name, selfPassOld, 1, td.OrgID, td.CompanyID)
		assignBaseRole(t, db, name)
	}
	table := models.SystemTable{Name: "plate_search", DisplayName: searchStrPtr("Проезд"), TableType: "cars", IsActive: true}
	require.NoError(t, db.Create(&table).Error)
	grantPostView(t, db, owner, table.ID)
	ownerID := userIDByName(t, db, owner)
	now := time.Now().UTC()
	from, to := now.AddDate(0, 0, -2).Format(time.DateOnly), now.AddDate(0, 0, 2).Format(time.DateOnly)
	// Номера заявок не содержат 002 и 003. Иначе поиск по трём цифрам
	// может найти заявку по её собственному номеру вместо номера машины.
	seed := func(number, plate string) (int, int) {
		t.Helper()
		app := models.Application{
			ApplicationNumber: &number, SenderUserID: ownerID, OrganizationID: td.OrgID, SendingDatetime: &now,
			Status: searchStrPtr(models.StatusInWork), Confirmation: searchStrPtr(models.ConfirmationApproved),
		}
		require.NoError(t, db.Create(&app).Error)
		active := 1
		att := models.Attachment{ApplicationID: &app.ID, AttachmentType: "cars", Status: &active, EntryDateFrom: &from, EntryDateTo: &to}
		require.NoError(t, db.Create(&att).Error)
		car := models.Car{AttachmentID: att.ID, CarNumber: &plate, CarBrand: searchStrPtr("Kamaz"), Status: &active}
		require.NoError(t, db.Create(&car).Error)
		require.NoError(t, db.Exec("INSERT INTO car_target_tables (car_id, table_id, order_index) VALUES (?, ?, 1)", car.ID, table.ID).Error)
		return app.ID, car.ID
	}
	first, firstCar := seed("20261111/571", "В 002 ВВ 799")
	second, secondCar := seed("20261111/572", "В 003 ВВ 799")
	require.NoError(t, db.Create(&models.ApplicationViewer{ApplicationID: first, UserID: userIDByName(t, db, viewer)}).Error)
	ownerToken, _ := testutil.LoginUser(t, e, owner, selfPassOld)
	viewerToken, _ := testutil.LoginUser(t, e, viewer, selfPassOld)
	tableURL := fmt.Sprintf("/cars/active-for-table/%d?q=", table.ID)

	type hit struct {
		ID      int  `json:"id"`
		Similar bool `json:"similar_plate"`
	}
	checkApplications := func(t *testing.T, token, query string, want []hit) {
		t.Helper()
		headers := testutil.AuthHeader(token)
		q := url.QueryEscape(query)
		center := testutil.GET(t, e, "/applications?per_page=10&search_query="+q, headers)
		require.Equal(t, http.StatusOK, center.Code, center.Body.String())
		require.Equal(t, want, testutil.ParseResponse[[]hit](t, center), "Центр заявок, %s", query)

		global := testutil.GET(t, e, "/search?types=applications&q="+q, headers)
		require.Equal(t, http.StatusOK, global.Code, global.Body.String())
		data := testutil.ParseResponse[services.SearchResponse](t, global)
		require.Empty(t, data.Degraded)
		got := []hit{}
		for _, group := range data.Groups {
			require.Equal(t, services.SearchTypeApplications, group.Type)
			for _, item := range group.Items {
				got = append(got, hit{item.ID, item.SimilarPlate})
			}
		}
		require.Equal(t, want, got, "Общий поиск, %s", query)
	}
	for _, tc := range []struct {
		query    string
		app, car int
	}{
		{"В 002 ВВ 799", first, firstCar}, {"В002ВВ799", first, firstCar},
		{"B 002 BB 799", first, firstCar}, {"B002BB799", first, firstCar},
		{"В 003 ВВ 799", second, secondCar}, {"В003ВВ799", second, secondCar},
		{"B 003 BB 799", second, secondCar}, {"B003BB799", second, secondCar},
		{"002", first, firstCar}, {"003", second, secondCar},
	} {
		t.Run(tc.query, func(t *testing.T) {
			apps, cars := []hit{{ID: tc.app}}, []hit{{ID: tc.car}}
			// Только короткий запрос допускает похожий номер после точного.
			switch tc.query {
			case "002":
				apps = append(apps, hit{second, true})
				cars = append(cars, hit{secondCar, true})
			case "003":
				apps = append(apps, hit{first, true})
				cars = append(cars, hit{firstCar, true})
			}
			checkApplications(t, ownerToken, tc.query, apps)
			rec := testutil.GET(t, e, tableURL+url.QueryEscape(tc.query), testutil.AuthHeader(ownerToken))
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			require.Equal(t, cars, testutil.ParseResponse[[]hit](t, rec), "Таблицы")
		})
	}
	t.Run("viewer", func(t *testing.T) {
		checkApplications(t, viewerToken, "B002BB799", []hit{{ID: first}})
		checkApplications(t, viewerToken, "B003BB799", []hit{})
		checkApplications(t, viewerToken, "003", []hit{{first, true}})
		rec := testutil.GET(t, e, tableURL+"B002BB799", testutil.AuthHeader(viewerToken))
		require.Equal(t, http.StatusForbidden, rec.Code)
		require.NotContains(t, rec.Body.String(), "В 002 ВВ 799")
	})
	t.Run("registry", func(t *testing.T) {
		cars := []models.UniqueCar{
			{Number: searchStrPtr("В 002 ВВ 799"), UserID: &ownerID, OrganizationID: &td.OrgID},
			{Number: searchStrPtr("В 003 ВВ 799"), UserID: &ownerID, OrganizationID: &td.OrgID},
		}
		require.NoError(t, db.Create(&cars).Error)
		headers := testutil.AuthHeader(ownerToken)
		for _, raw := range []string{"В 002 ВВ 799", "В002ВВ799", "B002BB799"} {
			q := url.QueryEscape(raw)
			registry := testutil.GET(t, e, "/unique-cars?filter_type=user&per_page=50&search_query="+q, headers)
			require.Equal(t, http.StatusOK, registry.Code)
			rows := testutil.ParseResponse[[]hit](t, registry)
			require.Equal(t, []hit{{ID: cars[0].ID}}, rows)
			global := testutil.GET(t, e, "/search?types=cars&q="+q, headers)
			require.Equal(t, http.StatusOK, global.Code)
			data := testutil.ParseResponse[services.SearchResponse](t, global)
			require.Empty(t, data.Degraded)
			require.Len(t, data.Groups, 1)
			require.Len(t, data.Groups[0].Items, 1)
			require.Equal(t, cars[0].ID, data.Groups[0].Items[0].ID)
		}
	})
}
