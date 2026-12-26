package handlers_test

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
	"systemburo/internal/models"
	"systemburo/internal/testutil"
)

func TestDeviceLegacySessionUpgradeRequiresMatchingCookies(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	testutil.RegisterUser(t, e, "device_legacy", "pass123", 1, td.OrgID, td.CompanyID)
	token, refresh := testutil.LoginUser(t, e, "device_legacy", "pass123")
	uid := getUserID(t, db, "device_legacy")
	var row models.AuthSession
	require.NoError(t, db.Where("user_id = ?", uid).Take(&row).Error)
	// Reproduce the persisted state of a session issued before this migration.
	require.NoError(t, db.Model(&row).Update("device_id", nil).Error)
	h := testutil.AuthHeader(token)
	bind := func() int { return testutil.POST(t, e, "/devices/bind", "{}", h).Code }
	require.Equal(t, http.StatusConflict, bind())
	h.Set("Cookie", "refresh_token="+refresh)
	rec := testutil.POST(t, e, "/devices/bind", "{}", h)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Contains(t, rec.Body.String(), `"current":true`)
	require.Len(t, rec.Result().Cookies(), 1)
	var updated models.AuthSession
	require.NoError(t, db.Where("user_id = ?", uid).Take(&updated).Error)
	require.NotNil(t, updated.DeviceID)
	require.False(t, updated.IsPersonal)
	require.Equal(t, row.LastActivityAt, updated.LastActivityAt)
	require.Equal(t, row.ExpiresAt, updated.ExpiresAt)
	// Losing the browser cookie must never silently claim a bound session.
	require.Equal(t, http.StatusConflict, bind())
	cookie := rec.Result().Cookies()[0]
	h.Set("Cookie", "refresh_token="+refresh+"; "+cookie.Name+"="+cookie.Value)
	require.Equal(t, http.StatusOK, bind())
}

func TestDeviceRestoreNoticeInOwnerFeed(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	a := pushDeviceLogin(t, e, "restore_reader", "pass123", 1, td.OrgID, td.CompanyID)
	b := pushDeviceLogin(t, e, "restore_other", "pass123", 1, td.OrgID, td.CompanyID)
	uid := getUserID(t, db, "restore_reader")
	require.NoError(t, db.Exec(`INSERT INTO notifications (user_id,type,projection_ref,created_at,is_read)
		VALUES (?, 'device_access_reset', '{"v":1,"type":"device_access_reset","facts":{"had_session":false,"had_personal":true,"had_push":true}}'::jsonb, now(),false)`, uid).Error)
	feed := testutil.GET(t, e, "/notifications", a)
	require.Equal(t, http.StatusOK, feed.Code)
	for _, text := range []string{"Система восстановлена из резервной копии", "Личный режим отключён", "Push-уведомления приостановлены"} {
		require.Contains(t, feed.Body.String(), text)
	}
	require.NotContains(t, feed.Body.String(), "Прежние сеансы завершены")
	require.NotContains(t, feed.Body.String(), "had_personal")
	other := testutil.GET(t, e, "/notifications", b)
	require.Equal(t, http.StatusOK, other.Code)
	require.NotContains(t, other.Body.String(), "device_access_reset")
}

func TestDeviceActionsAreOwnerScoped(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	a := pushDeviceLogin(t, e, "device_a", "pass123", 1, td.OrgID, td.CompanyID)
	b := pushDeviceLogin(t, e, "device_b", "pass123", 1, td.OrgID, td.CompanyID)
	var before, after models.UserDevice
	require.NoError(t, db.Where("user_id = ?", getUserID(t, db, "device_a")).Take(&before).Error)
	for _, action := range []string{"disable-push", "end-session", "rename", "revoke"} {
		res := testutil.POST(t, e, fmt.Sprintf("/devices/%d/%s", before.ID, action), `{"label":"Новое название"}`, b)
		require.Equal(t, http.StatusNotFound, res.Code, action)
	}
	require.NoError(t, db.Take(&after, before.ID).Error)
	require.Equal(t, before, after)
	require.Equal(t, http.StatusOK, testutil.GET(t, e, "/devices", a).Code)
}

func TestDeviceBindingAndPushChoices(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	a := pushDeviceLogin(t, e, "device_owner", "pass123", 1, td.OrgID, td.CompanyID)
	bind := testutil.POST(t, e, "/devices/bind", "{}", a)
	require.Equal(t, http.StatusOK, bind.Code)
	require.Contains(t, bind.Body.String(), `"current":true`)
	uid := getUserID(t, db, "device_owner")
	var p models.UserDevice
	require.NoError(t, db.Where("user_id = ?", uid).Take(&p).Error)
	const ep = "https://push.example.com/device-upgrade"
	path := "/notifications/push/subscribe"
	auto := `{"auto":true,"endpoint":"` + ep + `","keys":{"p256dh":"pub","auth":"key"}}`
	require.Equal(t, http.StatusConflict, testutil.POST(t, e, path, auto, a).Code)
	require.NoError(t, db.Create(&models.PushSubscription{UserID: uid, Endpoint: ep, P256dh: "pub", Auth: "key", Paused: true}).Error)
	require.Equal(t, http.StatusOK, testutil.POST(t, e, path, auto, a).Code)
	var subscription models.PushSubscription
	require.NoError(t, db.Where("endpoint = ?", ep).Take(&subscription).Error)
	require.Equal(t, &p.DeviceID, subscription.DeviceID)
	require.False(t, subscription.Paused)
	require.NotEmpty(t, subscription.BindingVersion)
	require.Equal(t, http.StatusOK, testutil.POST(t, e, fmt.Sprintf("/devices/%d/disable-push", p.ID), "{}", a).Code)
	require.Equal(t, http.StatusConflict, testutil.POST(t, e, path, auto, a).Code)
	require.NoError(t, db.Take(&p, p.ID).Error)
	require.False(t, p.PushEnabled)
	require.NoError(t, db.Model(&subscription).Updates(map[string]any{
		"device_id": nil, "family_id": "", "binding_version": "restore", "paused": true,
	}).Error)
	require.Equal(t, http.StatusConflict, testutil.POST(t, e, path, auto, a).Code, "restore cannot override manual opt-out")
	require.Equal(t, http.StatusOK, testutil.POST(t, e, path, subscribeBody(ep, "pub", "key"), a).Code)
	b := pushDeviceLogin(t, e, "device_shift", "pass123", 1, td.OrgID, td.CompanyID, a)
	require.Equal(t, http.StatusConflict, testutil.POST(t, e, path, auto, b).Code)
	require.Equal(t, http.StatusUnauthorized, testutil.POST(t, e, path, auto, a).Code)
	require.NoError(t, db.Take(&p, p.ID).Error)
	require.True(t, p.PushEnabled)
}
