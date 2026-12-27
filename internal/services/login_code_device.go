package services

import (
	"context"
	"time"

	"systemburo/internal/models"

	"gorm.io/gorm"
)

func loginCodeLifetime(personal bool, policy models.SessionPolicy) time.Duration {
	if personal {
		return time.Duration(policy.SessionHours) * time.Hour
	}
	return 10 * time.Minute
}

// The caller holds the user and browser locks. A first challenge can precede
// the very first binding, so a missing preference is normal before login.
func loginCodeProfile(ctx context.Context, tx *gorm.DB, userID int, browserHash string) (models.UserDevice, time.Duration, error) {
	var d models.UserDevice
	if userID <= 0 || browserHash == "" {
		return d, 0, nil
	}
	err := tx.WithContext(ctx).Table("user_devices AS d").
		Select("d.id, d.is_personal, d.login_code_verified_at, d.login_code_valid_until").
		Joins("JOIN browser_devices b ON b.id = d.device_id").
		Where("d.user_id = ? AND b.key_hash = ? AND d.revoked_at IS NULL", userID, browserHash).
		Limit(1).Find(&d).Error
	if err != nil || d.ID == 0 {
		return d, 0, err
	}
	var policy models.SessionPolicy
	if d.IsPersonal {
		policy, err = ReadSessionPolicy(ctx, tx)
		if err != nil {
			return d, 0, err
		}
	}
	return d, loginCodeLifetime(d.IsPersonal, policy), nil
}

// Both bounds apply. A shorter policy takes effect immediately, while a longer
// one or a switch to personal cannot extend the original confirmation.
func loginCodeCurrent(d models.UserDevice, lifetime time.Duration, now time.Time) bool {
	return d.LoginCodeVerifiedAt != nil && d.LoginCodeValidUntil != nil &&
		!now.Before(*d.LoginCodeVerifiedAt) && now.Before(*d.LoginCodeValidUntil) &&
		now.Before(d.LoginCodeVerifiedAt.Add(lifetime))
}

func loginCodeRemembered(ctx context.Context, tx *gorm.DB, userID int, browserHash string, now time.Time) (bool, error) {
	d, lifetime, err := loginCodeProfile(ctx, tx, userID, browserHash)
	return err == nil && loginCodeCurrent(d, lifetime, now), err
}

// Call only after a successful code check and BindDeviceLogin, in the same
// transaction. Ordinary password logins must leave both timestamps untouched.
func rememberLoginCode(ctx context.Context, tx *gorm.DB, userID int, browserHash string, now time.Time) error {
	d, lifetime, err := loginCodeProfile(ctx, tx, userID, browserHash)
	if err != nil {
		return err
	}
	if d.ID == 0 {
		return invalidSession()
	}
	if loginCodeCurrent(d, lifetime, now) {
		return nil
	}
	result := tx.WithContext(ctx).Model(&d).Where("user_id = ? AND revoked_at IS NULL", userID).
		Updates(map[string]any{"login_code_verified_at": now, "login_code_valid_until": now.Add(lifetime)})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return invalidSession()
	}
	return nil
}

// Keep the rows for the hourly send limit, including attempts on browsers
// which have not yet completed their first sign-in. Close expired rows too:
// their resend action must not supersede a newer code in another tab.
func closeLoginCodeChallenges(scope *gorm.DB, now time.Time) error {
	return scope.Model(&models.LoginCodeChallenge{}).
		Where("used_at IS NULL").Update("used_at", now).Error
}

func clearLoginCodeConfirmations(scope *gorm.DB) error {
	return scope.Model(&models.UserDevice{}).
		Where("(login_code_verified_at IS NOT NULL OR login_code_valid_until IS NOT NULL)").
		Updates(map[string]any{"login_code_verified_at": nil, "login_code_valid_until": nil}).Error
}

func invalidateLoginCodes(tx *gorm.DB, userID int, now time.Time) error {
	return invalidateOwnerLoginCodes(tx, []int{userID}, now)
}

func invalidateOwnerLoginCodes(tx *gorm.DB, userIDs []int, now time.Time) error {
	if err := clearLoginCodeConfirmations(tx.Where("user_id IN ?", userIDs)); err != nil {
		return err
	}
	return closeLoginCodeChallenges(tx.Where("user_id IN ?", userIDs), now)
}

func invalidateDeviceLoginCode(tx *gorm.DB, userID int, browser models.BrowserDevice, now time.Time) error {
	if err := clearLoginCodeConfirmations(tx.Where("user_id = ? AND device_id = ?", userID, browser.ID)); err != nil {
		return err
	}
	return closeLoginCodeChallenges(tx.Where("user_id = ? AND browser_hash = ?", userID, browser.KeyHash), now)
}

// A replay from an older family must not reset a later login on this browser.
// The binding and token rotation both run under the browser lock.
func invalidateFamilyLoginCode(tx *gorm.DB, userID int, familyID string, now time.Time) error {
	var browser models.BrowserDevice
	err := tx.Raw(`SELECT b.id, b.key_hash FROM browser_devices b
		JOIN auth_sessions s ON s.device_id = b.id
		WHERE s.user_id = ? AND s.family_id = ?
		AND EXISTS (SELECT 1 FROM refresh_tokens r WHERE r.user_id = s.user_id
			AND r.family_id = s.family_id AND r.created_at >= b.last_used_at)`, userID, familyID).Scan(&browser).Error
	if err != nil || browser.ID == 0 {
		return err
	}
	return invalidateDeviceLoginCode(tx, userID, browser, now)
}
