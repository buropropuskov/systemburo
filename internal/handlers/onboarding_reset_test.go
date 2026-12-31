package handlers_test

import (
	"fmt"
	"net/http"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

type tourRecord struct {
	version    int
	finished   bool
	generation int64
}

func allToursReset(generation int64) map[string]tourRecord {
	want := make(map[string]tourRecord, len(models.TourKeys))
	for _, key := range models.TourKeys {
		want[key] = tourRecord{generation: generation}
	}
	return want
}

// Отсутствие строки и сброс выглядят как null в completed, но различаются в БД и reset_generations.
func checkTourState(t *testing.T, e *echo.Echo, db *gorm.DB, token, username string, want map[string]tourRecord) {
	t.Helper()
	rows := tourRows(t, db, username)
	require.Len(t, rows, len(want))
	got := make(map[string]tourRecord, len(rows))
	for _, row := range rows {
		got[row.TourKey] = tourRecord{version: row.CompletedVersion, finished: row.Finished, generation: row.ResetGeneration}
		if row.CompletedVersion == 0 {
			require.Nil(t, row.CompletedAt, "после сброса %s дата должна быть NULL", row.TourKey)
		} else {
			require.NotNil(t, row.CompletedAt, "у отметки %s должна быть дата", row.TourKey)
		}
	}
	require.Equal(t, want, got, "прогресс в БД для %s", username)

	completed := make(map[string]any, len(models.TourKeys))
	generations := make(map[string]any, len(models.TourKeys))
	var finished []string
	for _, key := range models.TourKeys {
		state := want[key]
		generations[key] = float64(state.generation)
		completed[key] = nil
		if state.version > 0 {
			completed[key] = float64(state.version)
		}
		if state.finished {
			finished = append(finished, key)
		}
	}
	rec := testutil.GET(t, e, "/onboarding", testutil.AuthHeader(token))
	require.Equal(t, http.StatusOK, rec.Code)
	data := testutil.ParseMap(t, rec)
	require.Equal(t, completed, data["completed"])
	require.Equal(t, generations, data["reset_generations"])
	require.IsType(t, []any{}, data["finished"])
	require.ElementsMatch(t, finished, data["finished"])
}

func markTour(t *testing.T, e *echo.Echo, token, tour string, version int, finished bool, generation int64, status int) {
	t.Helper()
	body := fmt.Sprintf(`{"tour":%q,"version":%d,"finished":%t,"reset_generation":%d}`, tour, version, finished, generation)
	rec := testutil.POST(t, e, "/onboarding/complete", body, testutil.AuthHeader(token))
	require.Equal(t, status, rec.Code, "тур %s, номер сброса %d: %s", tour, generation, rec.Body.String())
}

func TestOnboarding_AdminReset_RejectsDelayedProgress(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	admin := testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID)
	token := testutil.RegisterAndLogin(t, e, "tour_user", "Password123!", 1, td.OrgID, td.CompanyID)
	reset := func(body string) {
		t.Helper()
		rec := testutil.POST(t, e, "/users/tour_user/onboarding/reset", body, testutil.AuthHeader(admin))
		require.Equal(t, http.StatusOK, rec.Code, "body: %s", rec.Body.String())
	}
	check := func(want map[string]tourRecord) {
		t.Helper()
		checkTourState(t, e, db, token, "tour_user", want)
	}
	const tour = models.TourUser
	markTour(t, e, token, tour, 1, true, -1, http.StatusBadRequest)
	markTour(t, e, token, tour, 1, true, 1, http.StatusConflict)
	check(map[string]tourRecord{})

	// Администратор сбрасывает курс, пока первая отметка ещё в очереди браузера.
	reset(`{"tour":"user"}`)
	require.Equal(t, http.StatusConflict, completeTour(t, e, token, tour, 1).Code)
	markTour(t, e, token, tour, 1, true, 0, http.StatusConflict)
	markTour(t, e, token, tour, 1, true, 2, http.StatusConflict)
	check(map[string]tourRecord{tour: {generation: 1}})

	// Esc гасит автозапуск, но сам по себе не даёт отметку «Пройден».
	markTour(t, e, token, tour, 1, false, 1, http.StatusOK)
	check(map[string]tourRecord{tour: {version: 1, generation: 1}})
	markTour(t, e, token, tour, 1, true, 1, http.StatusOK)
	markTour(t, e, token, tour, 1, false, 1, http.StatusOK)
	check(map[string]tourRecord{tour: {version: 1, finished: true, generation: 1}})

	// Общий сброс увеличивает номер отдельно для каждого курса.
	reset(`{}`)
	want := allToursReset(1)
	want[tour] = tourRecord{generation: 2}
	markTour(t, e, token, tour, 3, true, 1, http.StatusConflict)
	check(want)
	markTour(t, e, token, tour, 1, false, 2, http.StatusOK)
	markTour(t, e, token, tour, 3, true, 1, http.StatusConflict)
	want[tour] = tourRecord{version: 1, generation: 2}
	check(want)
}
