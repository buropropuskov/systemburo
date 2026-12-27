package services

import (
	"errors"
	"testing"
	"time"

	"systemburo/internal/models"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestLoginCodeDeviceLifetime(t *testing.T) {
	verified := time.Date(2026, 12, 31, 23, 55, 0, 0, time.UTC)
	for _, tc := range []struct {
		name     string
		personal bool
		lifetime time.Duration
	}{
		{"shared", false, 10 * time.Minute},
		{"personal", true, 3 * time.Hour},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			d := models.UserDevice{ID: 11, IsPersonal: tc.personal}
			hash := BrowserKeyHash("synthetic-browser")
			db := loginBudgetFaultDB(t, func(tx *gorm.DB) {
				switch row := tx.Statement.Dest.(type) {
				case *models.UserDevice:
					*row = d
				case *models.SystemSetting:
					require.True(t, d.IsPersonal)
					row.Value = `{"session_hours":3,"warning_minutes":10,"idle_minutes":30,"grace_minutes":5}`
				default:
					t.Fatalf("unexpected lookup %T", row)
				}
				tx.RowsAffected = 1
			})
			writes := 0
			require.NoError(t, db.Callback().Update().Replace("gorm:update", func(tx *gorm.DB) {
				writes++
				fields := tx.Statement.Dest.(map[string]any)
				at := fields["login_code_verified_at"].(time.Time)
				until := fields["login_code_valid_until"].(time.Time)
				d.LoginCodeVerifiedAt, d.LoginCodeValidUntil = &at, &until
				tx.RowsAffected = 1
			}))
			check := func(at time.Time, want bool) {
				t.Helper()
				ok, err := loginCodeRemembered(ctx, db, 7, hash, at)
				require.NoError(t, err)
				require.Equal(t, want, ok)
			}
			check(verified, false)
			require.NoError(t, rememberLoginCode(ctx, db, 7, hash, verified))
			require.Equal(t, verified, *d.LoginCodeVerifiedAt)
			deadline := verified.Add(tc.lifetime)
			require.Equal(t, deadline, *d.LoginCodeValidUntil)
			check(verified.Add(-time.Microsecond), false)
			check(verified, true)
			check(deadline.Add(-time.Microsecond), true)
			require.NoError(t, rememberLoginCode(ctx, db, 7, hash, verified.Add(time.Minute)))
			check(deadline, false)
			require.Equal(t, 1, writes)
			if !tc.personal {
				d.IsPersonal = true
				check(deadline.Add(-time.Microsecond), true)
				check(deadline, false)
			}
		})
	}
}

func TestLoginCodeDeviceRequiresBothBounds(t *testing.T) {
	start := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	until := start.Add(4 * time.Hour)
	d := models.UserDevice{LoginCodeVerifiedAt: &start, LoginCodeValidUntil: &until}
	require.True(t, loginCodeCurrent(d, 2*time.Hour, start.Add(time.Hour)))
	require.False(t, loginCodeCurrent(d, 2*time.Hour, start.Add(2*time.Hour)))
	require.False(t, loginCodeCurrent(d, 8*time.Hour, until))
	d.LoginCodeVerifiedAt = nil
	require.False(t, loginCodeCurrent(d, 4*time.Hour, start))
	d.LoginCodeVerifiedAt, d.LoginCodeValidUntil = &start, nil
	require.False(t, loginCodeCurrent(d, 4*time.Hour, start))
}

func TestLoginCodeDeviceRebind(t *testing.T) {
	verified := time.Date(2026, 12, 31, 23, 55, 0, 0, time.UTC)
	until := verified.Add(10 * time.Minute)
	d := models.UserDevice{ID: 11, UserID: 7, DeviceID: 19, LoginCodeVerifiedAt: &verified, LoginCodeValidUntil: &until}
	db := loginBudgetFaultDB(t, func(tx *gorm.DB) {
		*tx.Statement.Dest.(*models.UserDevice) = d
		tx.RowsAffected = 1
	})
	var fields []string
	require.NoError(t, db.Callback().Update().Replace("gorm:update", func(tx *gorm.DB) {
		fields = tx.Statement.Selects
		tx.RowsAffected = 1
	}))
	now := verified.Add(time.Minute)
	pref, err := updateLoginPreferences(db, d.UserID, d.DeviceID, "", now)
	require.NoError(t, err)
	require.True(t, loginCodeCurrent(pref, 10*time.Minute, now))
	require.NotContains(t, fields, "LoginCodeVerifiedAt")
	require.NotContains(t, fields, "LoginCodeValidUntil")

	d.RevokedAt = &now
	pref, err = updateLoginPreferences(db, d.UserID, d.DeviceID, "", now.Add(time.Minute))
	require.NoError(t, err)
	require.Nil(t, pref.LoginCodeVerifiedAt)
	require.Nil(t, pref.LoginCodeValidUntil)
	require.Contains(t, fields, "LoginCodeVerifiedAt")
	require.Contains(t, fields, "LoginCodeValidUntil")
}

func TestLoginCodeDeviceUnavailable(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	hash := BrowserKeyHash("synthetic-browser")
	fault := errors.New("synthetic lookup failure")
	missing := true
	db := loginBudgetFaultDB(t, func(tx *gorm.DB) {
		if !missing {
			tx.AddError(fault)
		}
	})
	ok, err := loginCodeRemembered(ctx, db, 7, hash, now)
	require.NoError(t, err)
	require.False(t, ok)
	require.Error(t, rememberLoginCode(ctx, db, 7, hash, now))
	missing = false
	ok, err = loginCodeRemembered(ctx, db, 7, hash, now)
	require.ErrorIs(t, err, fault)
	require.False(t, ok)
	require.ErrorIs(t, rememberLoginCode(ctx, db, 7, hash, now), fault)
}

func TestLoginCodeDeviceInvalidationPropagatesFailure(t *testing.T) {
	now := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	fault := errors.New("synthetic challenge failure")
	db := loginBudgetFaultDB(t, func(*gorm.DB) { t.Fatal("unexpected lookup") })
	var tables []string
	require.NoError(t, db.Callback().Update().Replace("gorm:update", func(tx *gorm.DB) {
		tables = append(tables, tx.Statement.Table)
		fields := tx.Statement.Dest.(map[string]any)
		switch tx.Statement.Table {
		case "user_devices":
			require.Equal(t, map[string]any{"login_code_verified_at": nil, "login_code_valid_until": nil}, fields)
		case "login_code_challenges":
			require.Equal(t, map[string]any{"used_at": now}, fields)
			tx.AddError(fault)
		}
	}))
	require.ErrorIs(t, invalidateLoginCodes(db, 7, now), fault)
	require.Equal(t, []string{"user_devices", "login_code_challenges"}, tables)
}
