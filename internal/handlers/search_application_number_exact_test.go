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

func TestSearchExactApplicationNumberAcrossCenterGlobalAndPosts(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	const owner, viewer = "number_owner", "number_viewer"
	for _, name := range []string{owner, viewer} {
		testutil.RegisterUser(t, e, name, selfPassOld, 1, td.OrgID, td.CompanyID)
		assignBaseRole(t, db, name)
	}
	cars := models.SystemTable{Name: "number_cars", TableType: "cars", IsActive: true}
	people := models.SystemTable{Name: "number_people", TableType: "people", IsActive: true}
	for _, table := range []*models.SystemTable{&cars, &people} {
		require.NoError(t, db.Create(table).Error)
		grantPostView(t, db, owner, table.ID)
	}
	ownerID := userIDByName(t, db, owner)
	now := time.Now().UTC()
	from, to := now.AddDate(0, 0, -2).Format(time.DateOnly), now.AddDate(0, 0, 2).Format(time.DateOnly)
	type hit struct {
		ID      int  `json:"id"`
		Similar bool `json:"similar_plate"`
	}
	type results struct {
		apps, cars, employees []hit
	}
	seed := func(number, message string, plates ...string) results {
		t.Helper()
		app := models.Application{
			ApplicationNumber: &number, Message: &message, SenderUserID: ownerID, OrganizationID: td.OrgID,
			SendingDatetime: &now, Status: searchStrPtr(models.StatusInWork), Confirmation: searchStrPtr(models.ConfirmationApproved),
		}
		require.NoError(t, db.Create(&app).Error)
		out := results{apps: []hit{{ID: app.ID}}}
		active := 1
		attachment := func(kind string) int {
			t.Helper()
			a := models.Attachment{ApplicationID: &app.ID, AttachmentType: kind, Status: &active, EntryDateFrom: &from, EntryDateTo: &to}
			require.NoError(t, db.Create(&a).Error)
			return a.ID
		}
		carAttachment, peopleAttachment := attachment("cars"), attachment("people")
		for _, plate := range plates {
			car := models.Car{AttachmentID: carAttachment, CarNumber: &plate, Status: &active}
			require.NoError(t, db.Create(&car).Error)
			require.NoError(t, db.Exec("INSERT INTO car_target_tables (car_id, table_id, order_index) VALUES (?, ?, 1)", car.ID, cars.ID).Error)
			out.cars = append(out.cars, hit{ID: car.ID})
		}
		employee := models.Employee{AttachmentID: &peopleAttachment, LastName: searchStrPtr("Сотрудник"), Status: &active}
		require.NoError(t, db.Create(&employee).Error)
		require.NoError(t, db.Exec("INSERT INTO employee_target_tables (employee_id, table_id, order_index) VALUES (?, ?, 1)", employee.ID, people.ID).Error)
		out.employees = []hit{{ID: employee.ID}}
		// Даже при совпадении номера пост не получает записи без назначения на него.
		require.NoError(t, db.Create(&models.Employee{AttachmentID: &peopleAttachment, LastName: searchStrPtr("Другой"), Status: &active}).Error)
		require.NoError(t, db.Create(&models.Car{AttachmentID: carAttachment, CarNumber: searchStrPtr(fmt.Sprintf("К %03d КК 777", app.ID)), Status: &active}).Error)
		return out
	}
	const firstNumber = "20261227/001"
	first := seed(firstNumber, "", "В 121 ВВ 799", "В 122 ВВ 799")
	// Упоминание номера в сообщении соседней заявки не является совпадением.
	second := seed("20261227/002", "В дополнение к № "+firstNumber, "В 123 ВВ 799")
	previous := seed("20261226/001", "", "В 124 ВВ 799")
	seed("20261227/1001", "", "В 125 ВВ 799")
	require.NoError(t, db.Create(&models.ApplicationViewer{ApplicationID: first.apps[0].ID, UserID: userIDByName(t, db, viewer)}).Error)
	ownerToken, _ := testutil.LoginUser(t, e, owner, selfPassOld)
	viewerToken, _ := testutil.LoginUser(t, e, viewer, selfPassOld)
	carURL := fmt.Sprintf("/cars/active-for-table/%d?q=", cars.ID)
	peopleURL := fmt.Sprintf("/employees/active-for-table/%d?q=", people.ID)

	checkApplications := func(t *testing.T, token, q string, want []hit) {
		t.Helper()
		headers := testutil.AuthHeader(token)
		center := testutil.GET(t, e, "/applications?per_page=10&search_query="+q, headers)
		require.Equal(t, http.StatusOK, center.Code, center.Body.String())
		require.ElementsMatch(t, want, testutil.ParseResponse[[]hit](t, center), "Центр заявок")
		global := testutil.GET(t, e, "/search?types=applications&q="+q, headers)
		require.Equal(t, http.StatusOK, global.Code, global.Body.String())
		data := testutil.ParseResponse[services.SearchResponse](t, global)
		require.Empty(t, data.Degraded)
		var got []hit
		for _, group := range data.Groups {
			require.Equal(t, services.SearchTypeApplications, group.Type)
			for _, item := range group.Items {
				got = append(got, hit{ID: item.ID, Similar: item.SimilarPlate})
			}
		}
		require.ElementsMatch(t, want, got, "Общий поиск")
	}
	for _, tc := range []struct {
		query string
		want  results
	}{
		{firstNumber, first},
		{"№" + firstNumber, first},
		{"№ " + firstNumber, first},
		{"20261227/002", second},
		{"20261226/001", previous},
		{"20261227/003", results{}},
		{"№ 20261228/001", results{}},
	} {
		t.Run(tc.query, func(t *testing.T) {
			q := url.QueryEscape(tc.query)
			checkApplications(t, ownerToken, q, tc.want.apps)
			for path, want := range map[string][]hit{carURL: tc.want.cars, peopleURL: tc.want.employees} {
				rec := testutil.GET(t, e, path+q, testutil.AuthHeader(ownerToken))
				require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
				require.ElementsMatch(t, want, testutil.ParseResponse[[]hit](t, rec), path)
			}
		})
	}
	t.Run("viewer", func(t *testing.T) {
		q := url.QueryEscape("№ " + firstNumber)
		checkApplications(t, viewerToken, q, first.apps)
		checkApplications(t, viewerToken, url.QueryEscape("20261227/002"), nil)
		for _, path := range []string{carURL, peopleURL} {
			rec := testutil.GET(t, e, path+q, testutil.AuthHeader(viewerToken))
			require.Equal(t, http.StatusForbidden, rec.Code)
			require.NotContains(t, rec.Body.String(), firstNumber)
		}
	})
}
