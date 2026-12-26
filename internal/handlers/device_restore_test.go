package handlers_test

import (
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"systemburo/internal/models"
	"systemburo/internal/testutil"
)

// Исполняем только шаг сброса в одноразовой тестовой БД. Сам сценарий
// восстановления, команды запуска и файловые архивы тест не затрагивает.
func TestDeviceRestoreBeforeFirstBinding(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	const username, password = "legacy_reader", "pass123"
	testutil.RegisterUser(t, e, username, password, 1, td.OrgID, td.CompanyID)
	uid := getUserID(t, db, username)
	// Первая миграция уже приостановила доставку. Владелец ещё не входил.
	const endpoint = "https://push.example.com/restore-before-login"
	for _, ep := range []string{endpoint, endpoint + "-second"} {
		require.NoError(t, db.Create(&models.PushSubscription{
			UserID: uid, Endpoint: ep, P256dh: "pub", Auth: "key", Paused: true,
		}).Error)
	}
	script, err := os.ReadFile("../../scripts/restore.sh")
	require.NoError(t, err)
	_, tail, ok := strings.Cut(strings.ReplaceAll(string(script), "\r", ""), "<<'RESET_SQL'\n")
	require.True(t, ok)
	step, _, ok := strings.Cut(tail, "\nRESET_SQL\n")
	require.True(t, ok)
	pool, err := db.DB()
	require.NoError(t, err)
	_, err = pool.Exec(step)
	require.NoError(t, err)

	var notices []models.Notification
	require.NoError(t, db.Where("user_id = ? AND type = ?", uid, "device_access_reset").Find(&notices).Error)
	require.Len(t, notices, 1)
	require.False(t, notices[0].IsRead)
	var paused int64
	require.NoError(t, db.Model(&models.PushSubscription{}).Where("user_id = ? AND device_id IS NULL AND paused", uid).Count(&paused).Error)
	require.EqualValues(t, 2, paused)

	login := testutil.POST(t, e, "/login", fmt.Sprintf(`{"username":%q,"password":%q}`, username, password), nil)
	require.Equal(t, http.StatusOK, login.Code)
	h := testutil.AuthHeader(testutil.ParseMap(t, login)["token"].(string))
	for _, cookie := range login.Result().Cookies() {
		if cookie.Name == "__Host-sb-browser" {
			h.Set("Cookie", cookie.Name+"="+cookie.Value)
		}
	}
	feed := testutil.GET(t, e, "/notifications", h)
	require.Equal(t, http.StatusOK, feed.Code)
	require.Contains(t, feed.Body.String(), "Push-уведомления приостановлены")
	require.NotContains(t, feed.Body.String(), "Прежние сеансы завершены")
	require.NotContains(t, feed.Body.String(), "Личный режим отключён")

	const path = "/notifications/push/subscribe"
	auto := `{"auto":true,"endpoint":"` + endpoint + `","keys":{"p256dh":"pub","auth":"key"}}`
	require.Equal(t, http.StatusOK, testutil.POST(t, e, path, auto, h).Code)
	require.NoError(t, db.Model(&models.PushSubscription{}).Where("user_id = ? AND device_id IS NOT NULL AND NOT paused", uid).Count(&paused).Error)
	require.EqualValues(t, 1, paused)
}
