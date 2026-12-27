package database_test

import (
	"strings"
	"testing"
	"time"

	"systemburo/internal/database"
	"systemburo/internal/models"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func TestLoginCodeChallengeMigrationAndRetention(t *testing.T) {
	tx := openEntityPeriodTestDB(t).Begin()
	require.NoError(t, tx.Error)
	defer func() { require.NoError(t, tx.Rollback().Error) }()
	schema := "login_codes_" + uuid.New().String()[:8]
	require.NoError(t, tx.Exec("CREATE SCHEMA "+schema).Error)
	require.NoError(t, tx.Exec("SET LOCAL search_path = "+schema+", pg_catalog").Error)
	assertPeriodReplaySchema(t, tx, schema)

	now := time.Date(2027, 1, 1, 0, 2, 0, 0, time.UTC)
	until := now.Add(time.Hour)
	require.NoError(t, tx.AutoMigrate(&models.User{}, &models.BrowserDevice{}))
	require.NoError(t, tx.Create(&models.UserType{ID: 1, Code: "login_code_fixture"}).Error)
	owner, other := models.User{Username: "code_owner"}, models.User{Username: "code_other"}
	require.NoError(t, tx.Create(&owner).Error)
	require.NoError(t, tx.Create(&other).Error)
	browser := models.BrowserDevice{
		KeyHash: strings.Repeat("a", 64), BindingVersion: uuid.NewString(), CreatedAt: now, LastUsedAt: now,
	}
	require.NoError(t, tx.Create(&browser).Error)
	// Legacy push trust must not count as a successful login code.
	require.NoError(t, tx.Exec(`CREATE TABLE user_devices (
		id bigserial PRIMARY KEY, user_id bigint NOT NULL, device_id bigint NOT NULL,
		label varchar(255) NOT NULL, trusted_until timestamptz, last_login_at timestamptz NOT NULL)`).Error)
	require.NoError(t, tx.Exec(`INSERT INTO user_devices (user_id, device_id, label, trusted_until, last_login_at)
		VALUES (?, ?, 'legacy', ?, ?)`, owner.ID, browser.ID, until, now).Error)
	require.NoError(t, tx.AutoMigrate(database.AllModels()...))
	var legacy models.UserDevice
	require.NoError(t, tx.Take(&legacy).Error)
	require.Nil(t, legacy.LoginCodeVerifiedAt)
	require.Nil(t, legacy.LoginCodeValidUntil)
	require.NotNil(t, legacy.TrustedUntil)
	require.True(t, legacy.TrustedUntil.Equal(until))
	require.NoError(t, tx.Model(&legacy).Updates(map[string]any{
		"login_code_verified_at": now, "login_code_valid_until": until,
	}).Error)

	issue := func(userID int, expires time.Time, used bool) string {
		t.Helper()
		row := models.LoginCodeChallenge{
			ID: uuid.NewString(), UserID: userID, BrowserHash: browser.KeyHash,
			CodeHash: strings.Repeat("b", 64), CreatedAt: expires.Add(-5 * time.Minute), ExpiresAt: expires,
		}
		if used {
			usedAt := row.CreatedAt.Add(time.Minute)
			row.UsedAt = &usedAt
		}
		require.NoError(t, tx.Omit("Attempts").Create(&row).Error)
		return row.ID
	}
	cutoff := now.Add(-24 * time.Hour)
	issue(owner.ID, cutoff.Add(-time.Second), false)
	issue(owner.ID, cutoff, true)
	recent := issue(owner.ID, cutoff.Add(time.Second), false)
	used := issue(owner.ID, now.Add(-time.Minute), true)
	active := issue(other.ID, now.Add(time.Minute), false)
	require.NoError(t, tx.AutoMigrate(database.AllModels()...))
	var replay models.UserDevice
	require.NoError(t, tx.Take(&replay, legacy.ID).Error)
	require.NotNil(t, replay.LoginCodeVerifiedAt)
	require.NotNil(t, replay.LoginCodeValidUntil)
	require.True(t, replay.LoginCodeVerifiedAt.Equal(now))
	require.True(t, replay.LoginCodeValidUntil.Equal(until))
	var definitions []string
	require.NoError(t, tx.Raw(`SELECT indexdef FROM pg_indexes
		WHERE schemaname = ? AND tablename = 'login_code_challenges'`, schema).Scan(&definitions).Error)
	indexes := strings.Join(definitions, "\n")
	require.Contains(t, indexes, "(user_id, created_at)")
	require.Contains(t, indexes, "(expires_at)")
	require.Contains(t, indexes, "(browser_hash) WHERE (used_at IS NULL)")
	var unattempted int64
	require.NoError(t, tx.Model(&models.LoginCodeChallenge{}).Where("attempts = 0").Count(&unattempted).Error)
	require.EqualValues(t, 5, unattempted)
	remaining := func() []string {
		t.Helper()
		var ids []string
		require.NoError(t, tx.Model(&models.LoginCodeChallenge{}).Pluck("id", &ids).Error)
		return ids
	}
	require.Len(t, remaining(), 5)
	require.NoError(t, database.SweepLoginCodeChallenges(t.Context(), tx, now))
	require.ElementsMatch(t, []string{recent, used, active}, remaining())
	require.NoError(t, tx.Delete(&owner).Error)
	require.Equal(t, []string{active}, remaining())
}
