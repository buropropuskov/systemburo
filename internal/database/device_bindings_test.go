package database_test

import (
	"fmt"
	"testing"
	"time"

	"systemburo/internal/database"
	"systemburo/internal/models"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestDeviceBindingsUpgradeAndRetention(t *testing.T) {
	tx := openEntityPeriodTestDB(t).Begin()
	require.NoError(t, tx.Error)
	defer func() { require.NoError(t, tx.Rollback().Error) }()
	schema := "devices_" + uuid.New().String()[:8]
	require.NoError(t, tx.Exec("CREATE SCHEMA "+schema).Error)
	require.NoError(t, tx.Exec("SET LOCAL search_path = "+schema+", pg_catalog").Error)
	assertPeriodReplaySchema(t, tx, schema)
	require.NoError(t, tx.AutoMigrate(database.AllModels()...))
	require.NoError(t, tx.Create(&models.UserType{ID: 1, Code: "device_fixture"}).Error)
	owner, other := models.User{Username: "device_owner"}, models.User{Username: "device_other"}
	require.NoError(t, tx.Create(&owner).Error)
	require.NoError(t, tx.Create(&other).Error)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	stale := now.AddDate(0, 0, -181)
	legacy := models.AuthSession{
		UserID: owner.ID, FamilyID: "legacy", ExpiresAt: now.Add(time.Hour),
		LastActivityAt: now, IsPersonal: true, SessionPolicy: models.DefaultSessionPolicy(),
	}
	require.NoError(t, tx.Create(&legacy).Error)
	for _, path := range []string{"one", "two"} {
		require.NoError(t, tx.Create(&models.PushSubscription{
			UserID: owner.ID, Endpoint: "https://push.invalid/" + path, P256dh: "key", Auth: "auth",
		}).Error)
	}
	require.NoError(t, database.InitializeDeviceBindings(tx))
	var session models.AuthSession
	require.NoError(t, tx.Where("family_id = ?", legacy.FamilyID).Take(&session).Error)
	require.Nil(t, session.DeviceID)
	require.False(t, session.IsPersonal)
	require.True(t, legacy.ExpiresAt.Equal(session.ExpiresAt))
	require.True(t, legacy.LastActivityAt.Equal(session.LastActivityAt))
	var count int64
	require.NoError(t, tx.Model(&models.PushSubscription{}).Where("device_id IS NULL AND paused").Count(&count).Error)
	require.EqualValues(t, 2, count)

	browser := func(id int) int {
		t.Helper()
		b := models.BrowserDevice{KeyHash: fmt.Sprintf("%064x", id), BindingVersion: uuid.NewString(), CreatedAt: stale, LastUsedAt: stale}
		require.NoError(t, tx.Create(&b).Error)
		return b.ID
	}
	bind := func(userID, deviceID int, login time.Time, trust *time.Time) {
		t.Helper()
		d := models.UserDevice{UserID: userID, DeviceID: deviceID, LastLoginAt: login, TrustedUntil: trust, CreatedAt: stale, UpdatedAt: stale}
		require.NoError(t, tx.Create(&d).Error)
	}
	shared, expired, trusted, withPush := browser(1), browser(2), browser(3), browser(4)
	until := now.Add(time.Hour)
	bind(owner.ID, shared, stale, nil)
	bind(other.ID, shared, stale, nil)
	bind(owner.ID, expired, stale, nil)
	bind(owner.ID, trusted, stale, &until)
	bind(owner.ID, withPush, stale, nil)
	reject := func(query string, args ...any) {
		t.Helper()
		err := tx.Transaction(func(sp *gorm.DB) error { return sp.Exec(query, args...).Error })
		var pg *pgconn.PgError
		require.ErrorAs(t, err, &pg)
		require.Equal(t, "23503", pg.Code)
	}
	reject("UPDATE auth_sessions SET device_id = ?, user_id = ?", trusted, other.ID)
	reject("UPDATE push_subscriptions SET device_id = ?, user_id = ? WHERE endpoint = ?", withPush, other.ID, "https://push.invalid/one")
	require.NoError(t, tx.Exec("UPDATE auth_sessions SET device_id = ?, is_personal = true", shared).Error)
	require.NoError(t, tx.Exec("UPDATE push_subscriptions SET device_id = ?, paused = false WHERE endpoint = ?", withPush, "https://push.invalid/one").Error)
	require.NoError(t, tx.AutoMigrate(database.AllModels()...))
	require.NoError(t, database.InitializeDeviceBindings(tx))
	require.NoError(t, tx.Model(&models.AuthSession{}).Where("device_id = ? AND is_personal", shared).Count(&count).Error)
	require.EqualValues(t, 1, count)
	require.NoError(t, tx.Model(&models.PushSubscription{}).Where("device_id = ? AND NOT paused", withPush).Count(&count).Error)
	require.EqualValues(t, 1, count)
	require.NoError(t, database.SweepDeviceBindings(t.Context(), tx, now, 180))
	var kept []int
	require.NoError(t, tx.Model(&models.UserDevice{}).Order("device_id").Pluck("device_id", &kept).Error)
	require.Equal(t, []int{shared, trusted, withPush}, kept)
	require.NoError(t, tx.Model(&models.BrowserDevice{}).Where("id = ?", expired).Count(&count).Error)
	require.Zero(t, count)
	require.NoError(t, tx.Delete(&owner).Error)
	for _, model := range []any{&models.AuthSession{}, &models.UserDevice{}, &models.PushSubscription{}} {
		require.NoError(t, tx.Model(model).Count(&count).Error)
		require.Zero(t, count)
	}
}
