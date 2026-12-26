package handlers_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestDeviceAPI_CurrentModeRenameAndAdminRevoke(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	owner := s1PolicyUser(t, db, td, "device_api_owner", false, false)
	login := testutil.POST(t, e, "/login", fmt.Sprintf(`{"username":"%s","password":"%s"}`, owner.Username, selfPassOld), nil)
	require.Equal(t, http.StatusOK, login.Code, login.Body.String())
	access := testutil.ParseMap(t, login)["token"].(string)
	headers := testutil.AuthHeader(access)
	var cookies []string
	for _, c := range login.Result().Cookies() {
		if c.Value != "" {
			cookies = append(cookies, c.Name+"="+c.Value)
		}
	}
	headers.Set("Cookie", strings.Join(cookies, "; "))
	read := func() models.DeviceView {
		t.Helper()
		rec := testutil.GET(t, e, "/devices", headers)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		for _, key := range []string{"family_id", "binding_version", "endpoint", "key_hash", "device_id", "user_id"} {
			require.NotContains(t, rec.Body.String(), key)
		}
		devices := testutil.ParseResponse[map[string][]models.DeviceView](t, rec)["devices"]
		require.Len(t, devices, 1)
		return devices[0]
	}
	device := read()
	require.True(t, device.Current)
	require.True(t, device.SessionActive)
	require.False(t, device.IsPersonal)
	var initial models.AuthSession
	require.NoError(t, db.Where("user_id = ?", owner.ID).Take(&initial).Error)
	const mode = `{"is_personal":true,"show_details_after_logout":true}`
	withoutCookie := testutil.PUT(t, e, "/devices/current", mode, testutil.AuthHeader(access))
	require.GreaterOrEqual(t, withoutCookie.Code, 400)
	require.False(t, read().IsPersonal)
	for _, body := range []string{`{}`, `{"is_personal":false,"show_details_after_logout":true}`} {
		require.Equal(t, http.StatusBadRequest, testutil.PUT(t, e, "/devices/current", body, headers).Code)
	}
	rec := testutil.PUT(t, e, "/devices/current", mode, headers)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	path := fmt.Sprintf("/devices/%d", device.ID)
	require.Equal(t, http.StatusOK, testutil.POST(t, e, path+"/rename", `{"label":"Мой телефон"}`, headers).Code)
	updated := read()
	require.Equal(t, "Мой телефон", updated.Label)
	require.True(t, updated.IsPersonal)
	require.True(t, updated.ShowDetailsAfterLogout)
	require.NotNil(t, updated.TrustedUntil)
	require.True(t, updated.TrustedUntil.Equal(device.LastLoginAt.Add(services.BrowserTrustDuration)))
	var after models.AuthSession
	require.NoError(t, db.Where("user_id = ?", owner.ID).Take(&after).Error)
	require.True(t, after.IsPersonal)
	require.True(t, initial.ExpiresAt.Equal(after.ExpiresAt))
	require.Equal(t, http.StatusOK, testutil.PUT(t, e, "/devices/current", `{"is_personal":false,"show_details_after_logout":false}`, headers).Code)
	shared := read()
	require.Nil(t, shared.TrustedUntil)
	require.False(t, shared.ShowDetailsAfterLogout)
	require.False(t, shared.IsPersonal)

	root := testutil.AuthHeader(testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID))
	admin := testutil.AuthHeader(testutil.RegisterManager(t, e, "device_api_admin", td.OrgID, td.CompanyID))
	manager := fetchUser(t, db, "device_api_admin")
	adminPath := fmt.Sprintf("/admin/users/%d/devices", owner.ID)
	revokePath := fmt.Sprintf("%s/%d/revoke", adminPath, device.ID)
	require.Equal(t, http.StatusForbidden, testutil.GET(t, e, adminPath, admin).Code)
	require.Equal(t, http.StatusNotFound, testutil.POST(t, e, path+"/revoke", "", admin).Code)
	setPermission := func(value string) {
		t.Helper()
		body := fmt.Sprintf(`{"permissions":[{"key":"%s","value":"%s"}]}`, services.KeyDevicesRevoke, value)
		rec := testutil.PUT(t, e, fmt.Sprintf("/permissions/user/%d", manager.ID), body, root)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	}
	setPermission("allow")
	adminList := testutil.GET(t, e, adminPath, admin)
	require.Equal(t, http.StatusOK, adminList.Code, adminList.Body.String())
	require.NotContains(t, adminList.Body.String(), "show_details_after_logout")
	require.NotContains(t, adminList.Body.String(), "trusted_until")
	require.Equal(t, http.StatusForbidden, testutil.GET(t, e, fmt.Sprintf("/admin/users/%d/devices", fetchUser(t, db, "testadmin").ID), admin).Code)
	setPermission("deny")
	require.Equal(t, http.StatusForbidden, testutil.POST(t, e, revokePath, "", admin).Code)
	require.True(t, read().SessionActive)
	rec = testutil.POST(t, e, revokePath, "", root)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, http.StatusUnauthorized, testutil.GET(t, e, "/devices", headers).Code)
	var entry models.AuditLog
	require.NoError(t, db.Where("entity_type = ? AND entity_id = ? AND action = ?", models.AuditEntityUser, owner.ID, "device_admin_revoked").Take(&entry).Error)
	require.NotNil(t, entry.ActorUserID)
	require.Equal(t, fetchUser(t, db, "testadmin").ID, *entry.ActorUserID)
	require.JSONEq(t, fmt.Sprintf(`{"user_device_id":%d,"result":"success"}`, device.ID), string(entry.Details))
}

func TestDeviceAPI_IndependentProfilesAndSharedBrowser(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	owner := s1PolicyUser(t, db, td, "devices_personal", false, false)
	colleague := s1PolicyUser(t, db, td, "devices_shared", false, false)
	first := signInProfile(t, db, owner, services.NewBrowserKey())
	first.enable(t, db, true)
	other := signInProfile(t, db, owner, services.NewBrowserKey())
	other.enable(t, db, false)
	d, sub := first.state(t, db)
	s := services.NewDeviceService(db)
	ctx := t.Context()
	action := func(action string) {
		t.Helper()
		require.NoError(t, s.Action(ctx, owner.ID, other.session.FamilyID, d.ID, action, ""))
	}
	require.Error(t, s.Update(ctx, owner.ID, other.session.FamilyID, first.key, true, true))
	action("end-session")
	_, background := first.state(t, db)
	require.NotEqual(t, sub.BindingVersion, background.BindingVersion)
	require.False(t, background.Paused)
	all, err := s.List(ctx, owner.ID, other.session.FamilyID, other.key)
	require.NoError(t, err)
	require.Len(t, all, 2)
	for _, profile := range all {
		require.Equal(t, profile.ID != d.ID, profile.Current)
		require.Equal(t, profile.Current, profile.SessionActive)
		require.True(t, profile.PushActive)
	}
	action("disable-push")
	pref, off := first.state(t, db)
	require.False(t, pref.PushEnabled)
	require.True(t, off.Paused)
	require.NotEqual(t, background.BindingVersion, off.BindingVersion)
	// A colleague takes over the browser and explicitly enables notifications.
	next := signInProfile(t, db, colleague, first.key)
	nextPref, _ := next.state(t, db)
	var browser models.BrowserDevice
	require.NoError(t, db.First(&browser, nextPref.DeviceID).Error)
	require.NoError(t, db.Model(&nextPref).Update("push_enabled", true).Error)
	require.NoError(t, db.Model(&off).Updates(map[string]any{"user_id": colleague.ID, "family_id": next.session.FamilyID, "paused": false, "binding_version": browser.BindingVersion}).Error)
	action("revoke")
	pref, active := first.state(t, db)
	require.NotNil(t, pref.RevokedAt)
	require.Nil(t, pref.TrustedUntil)
	require.False(t, active.Paused)
	require.Equal(t, colleague.ID, active.UserID)
	require.Equal(t, browser.BindingVersion, active.BindingVersion)
	list, err := s.List(ctx, colleague.ID, next.session.FamilyID, next.key)
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.True(t, list[0].PushActive)
	require.True(t, list[0].SessionActive)
	all, err = s.List(ctx, owner.ID, other.session.FamilyID, other.key)
	require.NoError(t, err)
	require.Len(t, all, 1)
	require.True(t, all[0].Current)
}
