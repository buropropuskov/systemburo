package handlers_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

type loginProfile struct {
	key, refresh string
	session      models.AuthSession
}

func signInProfile(t *testing.T, db *gorm.DB, owner models.User, key string) loginProfile {
	t.Helper()
	resp, err := newRefreshService(db).Login(context.Background(),
		models.LoginRequest{Username: owner.Username, Password: selfPassOld},
		&services.RequestMeta{BrowserKey: key, UserAgent: "Chrome/100 (Windows)"})
	require.NoError(t, err)
	claims, err := services.DecodeAccessToken(resp.Token, []byte(testutil.TestJWTSecret))
	require.NoError(t, err)
	var session models.AuthSession
	require.NoError(t, db.Where("user_id = ? AND family_id = ?", owner.ID, claims.SessionID).Take(&session).Error)
	require.NotNil(t, session.DeviceID)
	return loginProfile{key, resp.RefreshToken, session}
}

func (p loginProfile) state(t *testing.T, db *gorm.DB) (models.UserDevice, models.PushSubscription) {
	t.Helper()
	var pref models.UserDevice
	var sub models.PushSubscription
	require.NoError(t, db.Where("user_id = ? AND device_id = ?", p.session.UserID, *p.session.DeviceID).Take(&pref).Error)
	require.NoError(t, db.Where("device_id = ?", *p.session.DeviceID).Take(&sub).Error)
	return pref, sub
}

func (p loginProfile) enable(t *testing.T, db *gorm.DB, personal bool) {
	t.Helper()
	var browser models.BrowserDevice
	require.NoError(t, db.First(&browser, *p.session.DeviceID).Error)
	require.Equal(t, services.BrowserKeyHash(p.key), browser.KeyHash)
	fields := map[string]any{"label": "Рабочий", "is_personal": personal, "push_enabled": true, "show_details_after_logout": personal}
	if personal {
		fields["trusted_until"] = p.session.LastActivityAt.Add(services.BrowserTrustDuration)
	}
	require.NoError(t, db.Model(&models.UserDevice{}).Where("user_id = ? AND device_id = ?", p.session.UserID, browser.ID).Updates(fields).Error)
	require.NoError(t, db.Model(&p.session).Update("is_personal", personal).Error)
	require.NoError(t, db.Create(&models.PushSubscription{
		UserID: p.session.UserID, DeviceID: &browser.ID, BindingVersion: browser.BindingVersion, FamilyID: p.session.FamilyID,
		Endpoint: fmt.Sprintf("https://example.invalid/%d", browser.ID),
	}).Error)
}

func TestDeviceLoginSwitchAndRollback(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	owner := s1PolicyUser(t, db, td, "device_first", false, false)
	next := s1PolicyUser(t, db, td, "device_next", false, false)
	ctx := context.Background()
	p := signInProfile(t, db, owner, services.NewBrowserKey())
	p.enable(t, db, true)
	other := signInProfile(t, db, owner, services.NewBrowserKey())
	other.enable(t, db, true)
	_, before := p.state(t, db)
	broken, enabled := wrapForBreak(t, db, func(w *gorm.DB, fail *bool) {
		require.NoError(t, w.Callback().Update().Before("gorm:update").Register("test:fail_device_subscription", func(tx *gorm.DB) {
			if *fail && tx.Statement.Table == "push_subscriptions" {
				tx.AddError(errors.New("synthetic subscription failure"))
			}
		}))
	})
	*enabled = true
	_, err := newRefreshService(broken).Login(ctx, models.LoginRequest{Username: next.Username, Password: selfPassOld}, &services.RequestMeta{BrowserKey: p.key})
	require.Error(t, err)
	require.EqualValues(t, 0, liveSessionCount(t, db, next.ID))
	require.EqualValues(t, 2, liveSessionCount(t, db, owner.ID))
	pref, sub := p.state(t, db)
	require.True(t, pref.IsPersonal)
	require.Equal(t, before.BindingVersion, sub.BindingVersion)
	rotated, err := newRefreshService(db).RefreshToken(ctx, models.RefreshTokenRequest{RefreshToken: p.refresh}, nil)
	require.NoError(t, err)
	switched := signInProfile(t, db, next, p.key)
	require.Equal(t, *p.session.DeviceID, *switched.session.DeviceID)
	require.False(t, switched.session.IsPersonal)
	_, err = newRefreshService(db).RefreshToken(ctx, models.RefreshTokenRequest{RefreshToken: rotated.RefreshToken}, nil)
	require.Error(t, err)
	require.EqualValues(t, 1, liveSessionCount(t, db, owner.ID))
	pref, sub = p.state(t, db)
	require.False(t, pref.IsPersonal)
	require.Nil(t, pref.TrustedUntil)
	require.False(t, pref.ShowDetailsAfterLogout)
	require.True(t, pref.PushEnabled)
	require.True(t, sub.Paused)
	require.Equal(t, owner.ID, sub.UserID)
	untouched, active := other.state(t, db)
	require.NotNil(t, untouched.TrustedUntil)
	require.False(t, active.Paused)
	back := signInProfile(t, db, owner, p.key)
	pref, sub = back.state(t, db)
	require.Equal(t, "Рабочий", pref.Label)
	require.False(t, back.session.IsPersonal)
	require.False(t, sub.Paused)
	require.Equal(t, back.session.FamilyID, sub.FamilyID)
	require.NotEqual(t, before.BindingVersion, sub.BindingVersion)
	require.EqualValues(t, 0, liveSessionCount(t, db, next.ID))
	// With opt-in on both accounts the subscription follows the current login.
	// Delayed logout or revocation by the previous owner must not pause it.
	require.NoError(t, db.Model(&models.UserDevice{}).Where("device_id = ? AND user_id = ?", *p.session.DeviceID, next.ID).Update("push_enabled", true).Error)
	latest := signInProfile(t, db, next, p.key)
	_, current := latest.state(t, db)
	require.Equal(t, next.ID, current.UserID)
	require.Equal(t, latest.session.FamilyID, current.FamilyID)
	require.False(t, current.Paused)
	auth := newRefreshService(db)
	require.NoError(t, auth.Logout(ctx, owner.Username, models.LogoutRequest{RefreshToken: back.refresh}, nil))
	_, err = auth.LogoutAll(ctx, owner.Username)
	require.NoError(t, err)
	_, after := latest.state(t, db)
	require.Equal(t, current.BindingVersion, after.BindingVersion)
	require.False(t, after.Paused)
	var browser models.BrowserDevice
	require.NoError(t, db.First(&browser, *latest.session.DeviceID).Error)
	require.Equal(t, current.BindingVersion, browser.BindingVersion)
}

func TestDeviceLoginLogoutTrustAndPassword(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	owner := s1PolicyUser(t, db, td, "device_owner", false, false)
	ctx := context.Background()
	auth := newRefreshService(db)
	for _, personal := range []bool{false, true} {
		p := signInProfile(t, db, owner, services.NewBrowserKey())
		p.enable(t, db, personal)
		_, before := p.state(t, db)
		require.NoError(t, auth.Logout(ctx, owner.Username, models.LogoutRequest{RefreshToken: p.refresh}, nil))
		pref, sub := p.state(t, db)
		require.True(t, pref.PushEnabled)
		require.Equal(t, !personal, sub.Paused)
		require.NotEqual(t, before.BindingVersion, sub.BindingVersion)
		var browser models.BrowserDevice
		require.NoError(t, db.First(&browser, *p.session.DeviceID).Error)
		require.Equal(t, browser.BindingVersion, sub.BindingVersion)
		back := signInProfile(t, db, owner, p.key)
		pref, sub = back.state(t, db)
		require.Equal(t, personal, back.session.IsPersonal)
		require.False(t, sub.Paused)
		if personal {
			require.NotNil(t, pref.TrustedUntil)
			require.True(t, pref.LastLoginAt.Add(90*24*time.Hour).Equal(*pref.TrustedUntil))
		}
	}
	current := signInProfile(t, db, owner, services.NewBrowserKey())
	current.enable(t, db, true)
	old := signInProfile(t, db, owner, services.NewBrowserKey())
	old.enable(t, db, true)
	require.NoError(t, auth.Logout(ctx, owner.Username, models.LogoutRequest{RefreshToken: old.refresh}, nil))
	require.NoError(t, services.NewUserService(db, nil).ChangeOwnPassword(ctx, owner.ID,
		models.ChangeOwnPasswordRequest{CurrentPassword: selfPassOld, NewPassword: selfPassNew}, nil, current.refresh))
	pref, sub := old.state(t, db)
	require.Nil(t, pref.TrustedUntil)
	require.True(t, pref.IsPersonal)
	require.True(t, sub.Paused)
	pref, sub = current.state(t, db)
	require.NotNil(t, pref.TrustedUntil)
	require.False(t, sub.Paused)
	_, err := auth.LogoutAll(ctx, owner.Username)
	require.NoError(t, err)
	pref, sub = current.state(t, db)
	require.Nil(t, pref.TrustedUntil)
	require.True(t, sub.Paused)
}

func TestDeviceLoginAdministrativeRevocation(t *testing.T) {
	for _, operation := range []string{"reset", "ban", "archive"} {
		t.Run(operation, func(t *testing.T) {
			_, db, cleanup := testutil.SetupTestApp(t)
			defer cleanup()
			testutil.CleanDB(t, db)
			td := testutil.SeedTestData(t, db)
			owner := s1PolicyUser(t, db, td, "device_target", false, false)
			actor := s1FixtureActor(t, db)
			p := signInProfile(t, db, owner, services.NewBrowserKey())
			p.enable(t, db, true)
			ctx := context.Background()
			users := services.NewUserService(db, nil)
			switch operation {
			case "reset":
				require.NoError(t, users.UpdatePassword(ctx, actor, owner.Username, models.UpdatePasswordRequest{Password: selfPassNew}, nil))
			case "ban":
				bans := services.NewUserBanService(db, services.NewPermissionResolver(db), nil, services.NewAuditRecorder(db))
				require.NoError(t, bans.Ban(ctx, owner.ID, actor, "synthetic"))
			case "archive":
				require.NoError(t, users.Delete(ctx, actor, owner.Username))
			}
			require.EqualValues(t, 0, liveSessionCount(t, db, owner.ID))
			pref, sub := p.state(t, db)
			require.Nil(t, pref.TrustedUntil)
			require.False(t, pref.IsPersonal)
			require.False(t, pref.ShowDetailsAfterLogout)
			require.True(t, sub.Paused)
		})
	}
}
