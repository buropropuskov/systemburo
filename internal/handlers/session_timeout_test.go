package handlers_test

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"systemburo/internal/database"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

const timeoutSessionPath = "/auth/session"

type timeoutSessionState struct {
	ServerTime     time.Time `json:"server_time"`
	ExpiresAt      time.Time `json:"expires_at"`
	IdleWarningAt  time.Time `json:"idle_warning_at"`
	IdleExpiresAt  time.Time `json:"idle_expires_at"`
	WarningMinutes int       `json:"warning_minutes"`
	GraceMinutes   int       `json:"grace_minutes"`
}

func timeoutSessionResponse(t *testing.T, rec *httptest.ResponseRecorder) timeoutSessionState {
	t.Helper()
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	state := testutil.ParseResponse[timeoutSessionState](t, rec)
	for _, stamp := range []time.Time{state.ServerTime, state.ExpiresAt, state.IdleWarningAt, state.IdleExpiresAt} {
		require.False(t, stamp.IsZero())
		_, offset := stamp.Zone()
		require.Zero(t, offset)
	}
	require.Equal(t, 10, state.WarningMinutes)
	require.Equal(t, 5, state.GraceMinutes)
	return state
}

type timeoutDevice struct {
	headers http.Header
	cookie  http.Header
	userID  int
	family  string
}

func timeoutFixture(t *testing.T) (*echo.Echo, *gorm.DB, func() timeoutDevice) {
	t.Helper()
	e, db, cleanup := testutil.SetupTestApp(t)
	t.Cleanup(cleanup)
	testutil.CleanDB(t, db)
	t.Cleanup(func() { testutil.CleanDB(t, db) })
	td := testutil.SeedTestData(t, db)
	const username, password = "session_timeout", "session-test-password"
	testutil.RegisterUser(t, e, username, password, 1, td.OrgID, td.CompanyID)
	return e, db, func() timeoutDevice {
		t.Helper()
		access, refresh := testutil.LoginUser(t, e, username, password)
		require.NotEmpty(t, refresh)
		claims, err := services.DecodeAccessToken(access, []byte(testutil.TestJWTSecret))
		require.NoError(t, err)
		require.NotEmpty(t, claims.SessionID)
		cookie := http.Header{}
		cookie.Set("Cookie", services.RefreshCookieName+"="+refresh)
		return timeoutDevice{testutil.AuthHeader(access), cookie, claims.UserID, claims.SessionID}
	}
}

func (d timeoutDevice) row(db *gorm.DB) *gorm.DB {
	return db.Model(&models.AuthSession{}).Where("user_id = ? AND family_id = ?", d.userID, d.family)
}

func (d timeoutDevice) stored(t *testing.T, db *gorm.DB) models.AuthSession {
	t.Helper()
	var row models.AuthSession
	require.NoError(t, d.row(db).Take(&row).Error)
	return row
}

// Сдвигаем только серверный срок нужного устройства. Оба выданных токена ещё действуют.
func (d timeoutDevice) setTime(t *testing.T, db *gorm.DB, column string, value time.Time) {
	t.Helper()
	result := d.row(db).UpdateColumn(column, value)
	require.NoError(t, result.Error)
	require.EqualValues(t, 1, result.RowsAffected)
}

func TestSessionTimeout_LoginAndExtensionWindow(t *testing.T) {
	e, db, login := timeoutFixture(t)
	device := login()
	initial := device.stored(t, db)
	require.False(t, initial.IsPersonal)
	require.Equal(t, 16, initial.SessionHours)
	require.Equal(t, 10, initial.WarningMinutes)
	require.Equal(t, 30, initial.IdleMinutes)
	require.Equal(t, 5, initial.GraceMinutes)
	require.WithinDuration(t, initial.LastActivityAt.Add(16*time.Hour), initial.ExpiresAt, time.Microsecond)
	state := timeoutSessionResponse(t, testutil.GET(t, e, timeoutSessionPath, device.headers))
	require.WithinDuration(t, initial.ExpiresAt, state.ExpiresAt, time.Second)
	require.WithinDuration(t, initial.LastActivityAt.Add(30*time.Minute), state.IdleWarningAt, time.Second)
	require.WithinDuration(t, state.IdleWarningAt.Add(5*time.Minute), state.IdleExpiresAt, time.Second)

	early := state.ServerTime.Add(11 * time.Minute)
	device.setTime(t, db, "expires_at", early)
	extend := func() *httptest.ResponseRecorder {
		return testutil.POST(t, e, timeoutSessionPath+"/extend", "{}", device.headers)
	}
	require.Equal(t, http.StatusConflict, extend().Code)
	require.WithinDuration(t, early, device.stored(t, db).ExpiresAt, time.Microsecond)
	device.setTime(t, db, "expires_at", state.ServerTime.Add(9*time.Minute))
	extended := timeoutSessionResponse(t, extend())
	require.WithinDuration(t, extended.ServerTime.Add(16*time.Hour), extended.ExpiresAt, time.Second)
	require.WithinDuration(t, extended.ExpiresAt, device.stored(t, db).ExpiresAt, time.Second)
	require.Equal(t, http.StatusConflict, extend().Code)
}

func TestSessionTimeout_ActivityCannotDismissWarning(t *testing.T) {
	e, db, login := timeoutFixture(t)
	device := login()
	initial := device.stored(t, db)
	device.setTime(t, db, "last_activity_at", initial.LastActivityAt.Add(-15*time.Minute))
	active := timeoutSessionResponse(t, testutil.POST(t, e, timeoutSessionPath+"/activity", "{}", device.headers))
	require.WithinDuration(t, active.ServerTime.Add(30*time.Minute), active.IdleWarningAt, time.Second)
	require.WithinDuration(t, initial.ExpiresAt, active.ExpiresAt, time.Second)

	idleSince := active.ServerTime.Add(-32 * time.Minute)
	device.setTime(t, db, "last_activity_at", idleSince)
	warning := timeoutSessionResponse(t, testutil.GET(t, e, timeoutSessionPath, device.headers))
	require.WithinDuration(t, idleSince.Add(30*time.Minute), warning.IdleWarningAt, time.Second)
	require.WithinDuration(t, idleSince.Add(35*time.Minute), warning.IdleExpiresAt, time.Second)
	ignored := timeoutSessionResponse(t, testutil.POST(t, e, timeoutSessionPath+"/activity", "{}", device.headers))
	require.True(t, warning.IdleWarningAt.Equal(ignored.IdleWarningAt))
	require.True(t, warning.IdleExpiresAt.Equal(ignored.IdleExpiresAt))
	require.WithinDuration(t, idleSince, device.stored(t, db).LastActivityAt, time.Microsecond)

	confirmed := timeoutSessionResponse(t, testutil.POST(t, e, timeoutSessionPath+"/confirm", "{}", device.headers))
	require.WithinDuration(t, confirmed.ServerTime.Add(30*time.Minute), confirmed.IdleWarningAt, time.Second)
	require.WithinDuration(t, confirmed.ServerTime.Add(35*time.Minute), confirmed.IdleExpiresAt, time.Second)
	stored := device.stored(t, db)
	require.WithinDuration(t, confirmed.ServerTime, stored.LastActivityAt, time.Second)
	require.WithinDuration(t, initial.ExpiresAt, confirmed.ExpiresAt, time.Second)
	require.True(t, initial.ExpiresAt.Equal(stored.ExpiresAt))
}

func TestSessionTimeout_ExpiredDeviceCannotRefreshOrResume(t *testing.T) {
	for _, tc := range []struct {
		column string
		offset time.Duration
	}{
		{"expires_at", -time.Minute},
		{"last_activity_at", -36 * time.Minute},
	} {
		t.Run(tc.column, func(t *testing.T) {
			e, db, login := timeoutFixture(t)
			expired, other := login(), login()
			require.Equal(t, expired.userID, other.userID)
			require.NotEqual(t, expired.family, other.family)
			before := other.stored(t, db)
			expired.setTime(t, db, tc.column, before.LastActivityAt.Add(tc.offset))
			require.Equal(t, http.StatusUnauthorized, testutil.GET(t, e, "/users/me", expired.headers).Code)
			require.Equal(t, http.StatusUnauthorized, testutil.POST(t, e, "/refresh-token", "{}", expired.cookie).Code)
			for _, action := range []string{"activity", "confirm", "extend"} {
				rec := testutil.POST(t, e, timeoutSessionPath+"/"+action, "{}", expired.headers)
				require.Equal(t, http.StatusUnauthorized, rec.Code, action)
			}
			after := other.stored(t, db)
			require.True(t, before.ExpiresAt.Equal(after.ExpiresAt))
			require.True(t, before.LastActivityAt.Equal(after.LastActivityAt))
			require.Equal(t, http.StatusOK, testutil.GET(t, e, "/users/me", other.headers).Code)
			require.Equal(t, http.StatusOK, testutil.POST(t, e, "/refresh-token", "{}", other.cookie).Code)
			rotated := other.stored(t, db)
			require.True(t, before.ExpiresAt.Equal(rotated.ExpiresAt))
			require.True(t, before.LastActivityAt.Equal(rotated.LastActivityAt))
		})
	}
}

func TestSessionTimeout_TransitionRunsOnce(t *testing.T) {
	e, db, login := timeoutFixture(t)
	old, unused := login(), login()
	require.NoError(t, db.Where("user_id = ?", old.userID).Delete(&models.AuthSession{}).Error)
	require.NoError(t, db.Where("key = ?", "migration.auth_sessions_v1").Delete(&models.SystemSetting{}).Error)
	require.NoError(t, database.InitializeAuthSessions(db))
	initial := old.stored(t, db)
	require.True(t, initial.PendingUpgrade)
	require.False(t, initial.IsPersonal)
	old.setTime(t, db, "last_activity_at", initial.LastActivityAt.Add(-15*time.Minute))
	unused.setTime(t, db, "last_activity_at", initial.LastActivityAt.Add(-36*time.Minute))
	first := timeoutSessionResponse(t, testutil.GET(t, e, timeoutSessionPath, old.headers))
	require.WithinDuration(t, first.ServerTime.Add(35*time.Minute), first.IdleExpiresAt, time.Second)
	require.False(t, old.stored(t, db).PendingUpgrade)
	require.NoError(t, database.InitializeAuthSessions(db))
	second := timeoutSessionResponse(t, testutil.GET(t, e, timeoutSessionPath, old.headers))
	require.True(t, second.IdleExpiresAt.Equal(first.IdleExpiresAt))
	require.True(t, second.ExpiresAt.Equal(initial.ExpiresAt))
	require.Equal(t, http.StatusUnauthorized, testutil.GET(t, e, timeoutSessionPath, unused.headers).Code)
}

func TestSessionTimeout_PolicyAppliesToNewLogins(t *testing.T) {
	_, db, login := timeoutFixture(t)
	before := login()
	p := models.SessionPolicy{SessionHours: 12, WarningMinutes: 7, IdleMinutes: 41, GraceMinutes: 4}
	require.NoError(t, services.SaveSessionPolicy(t.Context(), db, p))
	after := login()
	require.Equal(t, models.DefaultSessionPolicy(), before.stored(t, db).SessionPolicy)
	require.Equal(t, p, after.stored(t, db).SessionPolicy)
}
