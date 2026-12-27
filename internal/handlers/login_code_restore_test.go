package handlers_test

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"systemburo/internal/models"
	"systemburo/internal/testutil"
)

// Execute only the isolated reset transaction, never the restore script itself.
func TestLoginCodeRestoreCannotReinstateConfirmation(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	const username = "restore_login_code"
	testutil.RegisterUser(t, e, username, "test-fixture", 1, td.OrgID, td.CompanyID)
	uid := getUserID(t, db, username)
	now := time.Now().UTC().Truncate(time.Microsecond)
	until := now.Add(time.Hour)
	for _, personal := range []bool{false, true} {
		b := models.BrowserDevice{KeyHash: uuid.NewString(), BindingVersion: uuid.NewString(), LastUsedAt: now}
		require.NoError(t, db.Create(&b).Error)
		d := models.UserDevice{UserID: uid, DeviceID: b.ID, LastLoginAt: now, IsPersonal: personal, LoginCodeVerifiedAt: &now, LoginCodeValidUntil: &until}
		require.NoError(t, db.Create(&d).Error)
		c := models.LoginCodeChallenge{ID: uuid.NewString(), UserID: uid, BrowserHash: b.KeyHash, CodeHash: "fixture", CreatedAt: now, ExpiresAt: until}
		require.NoError(t, db.Create(&c).Error)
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
	var devices []models.UserDevice
	require.NoError(t, db.Where("user_id = ?", uid).Find(&devices).Error)
	require.Len(t, devices, 2)
	for _, d := range devices {
		require.Nil(t, d.LoginCodeVerifiedAt)
		require.Nil(t, d.LoginCodeValidUntil)
	}
	var pending int64
	require.NoError(t, db.Model(&models.LoginCodeChallenge{}).Where("user_id = ? AND used_at IS NULL", uid).Count(&pending).Error)
	require.Zero(t, pending)
}
