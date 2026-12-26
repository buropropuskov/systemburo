package handlers_test

import (
	"context"
	"net/http"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestSessionPolicySettings(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	admin := testutil.AuthHeader(testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID))
	user := testutil.AuthHeader(testutil.RegisterAndLogin(t, e, "session_policy_user", "password123456789012345678901234", 1, td.OrgID, td.CompanyID))
	const path = "/settings/session-policy"
	const body = `{"session_hours":8,"warning_minutes":15,"idle_minutes":45,"grace_minutes":3}`
	read := func() models.SessionPolicy {
		t.Helper()
		rec := testutil.GET(t, e, path, admin)
		require.Equal(t, http.StatusOK, rec.Code)
		return testutil.ParseResponse[models.SessionPolicy](t, rec)
	}

	require.Equal(t, http.StatusUnauthorized, testutil.GET(t, e, path, nil).Code)
	require.Equal(t, http.StatusForbidden, testutil.GET(t, e, path, user).Code)
	require.Equal(t, http.StatusForbidden, testutil.PUT(t, e, path, body, user).Code)
	require.Equal(t, models.SessionPolicy{SessionHours: 16, WarningMinutes: 10, IdleMinutes: 30, GraceMinutes: 5}, read())

	const key = "auth.session_policy"
	defer func() {
		require.NoError(t, db.Where("key = ?", key).Delete(&models.SystemSetting{}).Error)
	}()
	rec := testutil.PUT(t, e, path, body, admin)
	require.Equal(t, http.StatusOK, rec.Code)
	want := models.SessionPolicy{SessionHours: 8, WarningMinutes: 15, IdleMinutes: 45, GraceMinutes: 3}
	require.Equal(t, want, testutil.ParseResponse[models.SessionPolicy](t, rec))
	require.Equal(t, want, read())

	const invalid = `{"session_hours":1,"warning_minutes":60,"idle_minutes":45,"grace_minutes":3}`
	require.Equal(t, http.StatusBadRequest, testutil.PUT(t, e, path, invalid, admin).Code)
	require.Equal(t, http.StatusBadRequest, testutil.PUT(t, e, "/settings/"+key, `{"value":"{}"}`, admin).Code)
	require.Equal(t, want, read())

	const replacement = `{"session_hours":12,"warning_minutes":20,"idle_minutes":40,"grace_minutes":4}`
	require.Equal(t, http.StatusOK, testutil.PUT(t, e, path, replacement, admin).Code)
	require.Equal(t, models.SessionPolicy{SessionHours: 12, WarningMinutes: 20, IdleMinutes: 40, GraceMinutes: 4}, read())

	// Повреждённая запись не должна приводить к выдаче настроек по умолчанию или старых значений.
	result := db.Model(&models.SystemSetting{}).Where("key = ?", key).Update("value", invalid)
	require.NoError(t, result.Error)
	require.EqualValues(t, 1, result.RowsAffected)
	_, err := services.ReadSessionPolicy(context.Background(), db)
	require.Error(t, err)
}
