package services_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"systemburo/internal/models"
	"systemburo/internal/services"
)

func TestDevicePreviewRechecksOwnerSessionTrustAndAudience(t *testing.T) {
	f := setupIntentFixture(t)
	ctx := context.Background()
	app := f.createApplication(t, f.db)
	require.NoError(t, f.db.Model(&models.Organization{}).Where("id = ?", f.orgID).Update("name", "Организация А").Error)
	require.NoError(t, services.EnqueueApplicationSubmittedNotificationTx(ctx, f.db, app.ID, f.author.ID))
	processed, failed := f.worker.Process(ctx)
	require.Equal(t, 1, processed)
	require.Zero(t, failed)
	user := f.approver.ID
	var n models.Notification
	require.NoError(t, f.db.Where("user_id = ? AND type = ?", user, services.NotificationTypeApplicationApprovalRequired).Take(&n).Error)
	key := services.NewBrowserKey()
	now := time.Now().UTC()
	device := models.BrowserDevice{KeyHash: services.BrowserKeyHash(key), BindingVersion: uuid.NewString(), LastUsedAt: now}
	require.NoError(t, f.db.Create(&device).Error)
	prefs := models.UserDevice{UserID: user, DeviceID: device.ID, PushEnabled: true, LastLoginAt: now}
	require.NoError(t, f.db.Create(&prefs).Error)
	sub := models.PushSubscription{DeviceID: &device.ID, UserID: user, FamilyID: uuid.NewString(), BindingVersion: device.BindingVersion, Endpoint: "https://push.example.invalid/test"}
	require.NoError(t, f.db.Create(&sub).Error)
	svc := services.NewPushService(f.db, "test-public", "test-private", "")
	defer svc.Shutdown(ctx)
	preview := svc.(services.PushPreviewer)
	signal := func() string {
		body, err := services.PushSignalForTest(svc, sub, device.KeyHash, n.ID)
		require.NoError(t, err)
		var data map[string]string
		require.NoError(t, json.Unmarshal(body, &data))
		return data["signal"]
	}
	raw := signal()
	reject := func() {
		t.Helper()
		_, err := preview.Preview(ctx, key, raw)
		require.Error(t, err)
	}
	reject()
	until := now.Add(time.Hour)
	clock := models.AuthSession{UserID: user, FamilyID: sub.FamilyID, DeviceID: &device.ID,
		SessionPolicy: models.DefaultSessionPolicy(), ExpiresAt: until, LastActivityAt: now}
	require.NoError(t, f.db.Create(&clock).Error)
	token := models.RefreshToken{UserID: user, FamilyID: sub.FamilyID, ExpiresAt: until, TokenHash: uuid.NewString()}
	require.NoError(t, f.db.Create(&token).Error)
	_, err := preview.Preview(ctx, services.NewBrowserKey(), raw)
	require.Error(t, err)
	active, err := preview.Preview(ctx, key, raw)
	require.NoError(t, err)
	require.Equal(t, "Новая заявка на согласование", active.Title)
	require.Equal(t, "Организация А · № INTENT-1", active.Body)
	require.Contains(t, active.URL, "/?open_application=")
	require.NoError(t, f.db.Model(&token).Update("is_revoked", true).Error)
	reject()
	require.NoError(t, f.db.Model(&prefs).Updates(map[string]any{"is_personal": true, "trusted_until": until}).Error)
	background, err := preview.Preview(ctx, key, raw)
	require.NoError(t, err)
	require.Equal(t, active.Title, background.Title)
	require.Empty(t, background.Body)
	require.Equal(t, "/", background.URL)
	require.NoError(t, f.db.Model(&prefs).Update("show_details_after_logout", true).Error)
	details, err := preview.Preview(ctx, key, raw)
	require.NoError(t, err)
	require.Equal(t, active.Body, details.Body)
	require.NoError(t, f.db.Model(&prefs).Update("trusted_until", now.Add(-time.Hour)).Error)
	reject()
	require.NoError(t, f.db.Model(&prefs).Update("trusted_until", until).Error)
	require.NoError(t, f.db.Model(&sub).Update("paused", true).Error)
	reject()
	require.NoError(t, f.db.Model(&sub).Update("paused", false).Error)
	require.NoError(t, f.db.Model(&f.approver).Update("is_banned", true).Error)
	reject()
	require.NoError(t, f.db.Model(&f.approver).Update("is_banned", false).Error)
	version := uuid.NewString()
	require.NoError(t, f.db.Model(&device).Update("binding_version", version).Error)
	require.NoError(t, f.db.Model(&sub).Update("binding_version", version).Error)
	reject()
	sub.BindingVersion = version
	raw = signal()
	_, err = preview.Preview(ctx, key, raw)
	require.NoError(t, err)
	require.NoError(t, f.db.Where("application_id = ? AND user_id = ?", app.ID, user).Delete(&models.ApplicationResponsibleUser{}).Error)
	reject()
}
