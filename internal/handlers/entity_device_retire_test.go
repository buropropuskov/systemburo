package handlers_test

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"systemburo/internal/entityarchive"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestEntityImportSkipsLegacyPushCredentials(t *testing.T) {
	_, db, uploadDir, cleanup := testutil.SetupTestAppWithUploads(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	f, dir := importFixture(t, db, uploadDir)
	body := []byte(fmt.Sprintf(`{"id":1,"user_id":%d,"endpoint":"https://push.invalid/old","p256dh":"key","auth":"auth"}`+"\n", f.app.SenderUserID))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tables", "push_subscriptions.jsonl"), body, 0o600))
	sum := sha256.Sum256(body)
	mutateManifest(t, dir, func(m *entityarchive.Manifest) {
		file := entityarchive.TableFile{
			Table: "push_subscriptions", Rows: 1, Columns: []string{"id", "user_id", "endpoint", "p256dh", "auth"},
			File: "tables/push_subscriptions.jsonl", Bytes: int64(len(body)), SHA256: hex.EncodeToString(sum[:]),
		}
		m.Tables = append([]entityarchive.TableFile{file}, m.Tables...)
	})
	testutil.CleanDB(t, db)
	res, err := entityarchive.Import(t.Context(), db, dir, entityarchive.ImportOptions{
		UploadPath: t.TempDir(), Recorder: services.NewAuditRecorder(db), Apply: true,
	})
	require.NoError(t, err)
	require.Contains(t, strings.Join(res.Warnings, " "), "Подписки на уведомления")
	require.NoError(t, db.First(&models.User{}, f.app.SenderUserID).Error)
	for _, model := range []any{&models.PushSubscription{}, &models.UserDevice{}, &models.AuthSession{}} {
		var count int64
		require.NoError(t, db.Model(model).Where("user_id = ?", f.app.SenderUserID).Count(&count).Error)
		require.Zero(t, count)
	}
}

func TestEntityRestoreDoesNotRestoreDeviceTrust(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	user := seedRetireUser(t, db, "retired_owner", td.OrgID, true)
	other := models.Organization{Name: "Соседняя организация"}
	require.NoError(t, db.Create(&other).Error)
	peer := seedRetireUser(t, db, "other_owner", other.ID, true)
	now := time.Now().UTC()
	until := now.Add(time.Hour)
	// No active tokens: background trust can outlive a session.
	for _, owner := range []int{user, peer} {
		browser := models.BrowserDevice{KeyHash: fmt.Sprintf("%064x", owner), BindingVersion: "fixture", LastUsedAt: now}
		require.NoError(t, db.Create(&browser).Error)
		require.NoError(t, db.Create(&models.UserDevice{
			UserID: owner, DeviceID: browser.ID, LastLoginAt: now, TrustedUntil: &until,
			PushEnabled: true, IsPersonal: true, ShowDetailsAfterLogout: true,
		}).Error)
		require.NoError(t, db.Create(&models.PushSubscription{
			UserID: owner, DeviceID: &browser.ID, Endpoint: "https://push.invalid/" + browser.KeyHash,
			BindingVersion: browser.BindingVersion, FamilyID: "previous",
		}).Error)
	}
	check := func(owner int, trusted bool) {
		t.Helper()
		var pref models.UserDevice
		require.NoError(t, db.Where("user_id = ?", owner).Take(&pref).Error)
		require.True(t, pref.PushEnabled)
		require.Equal(t, trusted, pref.TrustedUntil != nil)
		require.Equal(t, trusted, pref.IsPersonal)
		require.Equal(t, trusted, pref.ShowDetailsAfterLogout)
		var sub models.PushSubscription
		require.NoError(t, db.Where("user_id = ?", owner).Take(&sub).Error)
		require.Equal(t, !trusted, sub.Paused)
	}
	rec := services.NewAuditRecorder(db)
	_, err := entityarchive.Retire(t.Context(), db, rec, entityarchive.TypeOrganization, td.OrgID, nil, false)
	require.NoError(t, err)
	check(user, true)
	_, err = entityarchive.Retire(t.Context(), db, rec, entityarchive.TypeOrganization, td.OrgID, nil, true)
	require.NoError(t, err)
	check(user, false)
	check(peer, true)
	_, err = entityarchive.Restore(t.Context(), db, rec, entityarchive.TypeOrganization, td.OrgID, nil, true)
	require.NoError(t, err)
	require.True(t, userIsActive(t, db, user))
	check(user, false)
	check(peer, true)
}
