package services

import (
	"context"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"systemburo/internal/models"
)

// Keep a short display name rather than persisting the full, client-controlled UA.
func loginDeviceLabel(ua string) string {
	browser := "Браузер"
	switch {
	case strings.Contains(ua, "YaBrowser/"):
		browser = "Яндекс Браузер"
	case strings.Contains(ua, "Edg/"), strings.Contains(ua, "EdgA/"), strings.Contains(ua, "EdgiOS/"):
		browser = "Edge"
	case strings.Contains(ua, "OPR/"):
		browser = "Opera"
	case strings.Contains(ua, "Firefox/"), strings.Contains(ua, "FxiOS/"):
		browser = "Firefox"
	case strings.Contains(ua, "Chrome/"), strings.Contains(ua, "CriOS/"):
		browser = "Chrome"
	case strings.Contains(ua, "Safari/"):
		browser = "Safari"
	}
	for _, platform := range []string{"Android", "iPhone", "iPad", "Windows", "Macintosh", "Linux"} {
		if strings.Contains(ua, platform) {
			return browser + " · " + platform
		}
	}
	return browser
}

// BindDeviceLogin runs inside the login transaction under the owner's lock.
// The browser upsert serializes logins across accounts, before locking old
// refresh tokens, preferences and finally the subscription.
func BindDeviceLogin(ctx context.Context, tx *gorm.DB, userID int, familyID, rawKey, label string, now time.Time) error {
	if userID <= 0 || familyID == "" || rawKey == "" {
		return invalidSession()
	}
	tx = tx.WithContext(ctx)
	browser := models.BrowserDevice{
		KeyHash: BrowserKeyHash(rawKey), BindingVersion: uuid.NewString(), CreatedAt: now, LastUsedAt: now,
	}
	if err := tx.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "key_hash"}},
		DoUpdates: clause.AssignmentColumns([]string{"binding_version", "last_used_at"}),
	}, clause.Returning{}).Create(&browser).Error; err != nil {
		return err
	}
	previous := tx.Model(&models.AuthSession{}).Select("user_id, family_id").
		Where("device_id = ? AND NOT (user_id = ? AND family_id = ?)", browser.ID, userID, familyID)
	if err := tx.Model(&models.RefreshToken{}).
		Where("is_revoked = false AND (user_id, family_id) IN (?)", previous).
		Updates(map[string]any{"is_revoked": true, "revoked_at": now}).Error; err != nil {
		return err
	}
	if err := tx.Model(&models.UserDevice{}).Where("device_id = ? AND user_id <> ?", browser.ID, userID).
		Where(`(is_personal OR show_details_after_logout OR trusted_until IS NOT NULL
			OR login_code_verified_at IS NOT NULL OR login_code_valid_until IS NOT NULL)`).
		Updates(map[string]any{
			"is_personal": false, "show_details_after_logout": false, "trusted_until": nil,
			"login_code_verified_at": nil, "login_code_valid_until": nil,
		}).Error; err != nil {
		return err
	}
	if err := closeLoginCodeChallenges(tx.Where("browser_hash = ? AND user_id <> ?", browser.KeyHash, userID), now); err != nil {
		return err
	}
	pref, err := updateLoginPreferences(tx, userID, browser.ID, label, now)
	if err != nil {
		return err
	}
	update := tx.Model(&models.AuthSession{}).Where("user_id = ? AND family_id = ? AND device_id IS NULL", userID, familyID).
		Updates(map[string]any{"device_id": browser.ID, "is_personal": pref.IsPersonal})
	if update.Error != nil {
		return update.Error
	}
	if update.RowsAffected != 1 {
		return invalidSession()
	}
	sub := tx.Model(&models.PushSubscription{}).Where("device_id = ?", browser.ID)
	if !pref.PushEnabled {
		// Never transfer another user's subscription without the new user's opt-in.
		if err := sub.Session(&gorm.Session{}).Where("user_id <> ?", userID).Update("paused", true).Error; err != nil {
			return err
		}
		sub = sub.Where("user_id = ?", userID)
	}
	return sub.Updates(map[string]any{
		"user_id": userID, "family_id": familyID, "binding_version": browser.BindingVersion, "paused": !pref.PushEnabled,
	}).Error
}

func updateLoginPreferences(tx *gorm.DB, userID, deviceID int, label string, now time.Time) (models.UserDevice, error) {
	var pref models.UserDevice
	result := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("user_id = ? AND device_id = ?", userID, deviceID).Limit(1).Find(&pref)
	if result.Error != nil {
		return pref, result.Error
	}
	revoked := pref.RevokedAt != nil
	if result.RowsAffected == 0 || revoked {
		pref = models.UserDevice{ID: pref.ID, UserID: userID, DeviceID: deviceID, Label: loginDeviceLabel(label)}
	}
	pref.LastLoginAt = now
	pref.TrustedUntil = nil
	if pref.IsPersonal {
		until := now.Add(BrowserTrustDuration)
		pref.TrustedUntil = &until
	}
	if pref.ID == 0 {
		err := tx.Create(&pref).Error
		return pref, err
	}
	fields := []string{"Label", "LastLoginAt", "TrustedUntil", "RevokedAt", "IsPersonal", "PushEnabled", "ShowDetailsAfterLogout"}
	if revoked {
		fields = append(fields, "LoginCodeVerifiedAt", "LoginCodeValidUntil")
	}
	err := tx.Model(&pref).Select(fields).Updates(&pref).Error
	return pref, err
}

// A sign-in by another user locks a different users row. Synchronize rotation
// with that sign-in so it cannot leave a new descendant after family revocation.
func lockRefreshBrowser(tx *gorm.DB, userID int, tokenHash string) error {
	var id int
	return tx.Raw(`SELECT b.id FROM browser_devices b
		JOIN auth_sessions s ON s.device_id = b.id
		JOIN refresh_tokens r ON r.user_id = s.user_id AND r.family_id = s.family_id
		WHERE r.user_id = ? AND r.token_hash = ? FOR UPDATE OF b`, userID, tokenHash).Scan(&id).Error
}

// A normal logout keeps explicitly trusted personal delivery. Token reuse
// suspends even that delivery, but never a later login on the same browser.
func pauseDeviceFamily(tx *gorm.DB, userID int, familyID string, now time.Time, force bool) error {
	if familyID == "" {
		return nil
	}
	q := tx.Model(&models.PushSubscription{}).Where("user_id = ? AND family_id = ?", userID, familyID)
	if force {
		if err := invalidateFamilyLoginCode(tx, userID, familyID, now); err != nil {
			return err
		}
		return q.Update("paused", true).Error
	}
	// Only called for a newly revoked family under the browser lock. Invalidate
	// queued previews even when the owner permits background notifications.
	version := uuid.NewString()
	device := tx.Model(&models.AuthSession{}).Select("device_id").Where("user_id = ? AND family_id = ?", userID, familyID)
	if err := tx.Model(&models.BrowserDevice{}).Where("id IN (?)", device).Update("binding_version", version).Error; err != nil {
		return err
	}
	personal := tx.Model(&models.UserDevice{}).Select("device_id").
		Where("user_id = ? AND is_personal AND push_enabled AND revoked_at IS NULL AND trusted_until > ?", userID, now)
	return q.Updates(map[string]any{
		"binding_version": version, "paused": gorm.Expr("paused OR device_id NOT IN (?)", personal),
	}).Error
}

// RevokeDeviceTrust is also used by organization archival under the same
// transaction and owner locks as token revocation.
func RevokeDeviceTrust(tx *gorm.DB, userIDs []int, exceptFamilyID string, resetPersonal bool) error {
	if len(userIDs) == 0 {
		return nil
	}
	return revokeDeviceTrust(tx, userIDs, exceptFamilyID, resetPersonal)
}

// Include profiles whose session already ended. A trusted personal profile may
// still receive notifications after logout, even with no live refresh token.
func revokeDeviceTrust(tx *gorm.DB, userIDs []int, exceptFamilyID string, resetPersonal bool) error {
	devices := tx.Model(&models.UserDevice{}).Where("user_id IN ?", userIDs)
	subs := tx.Model(&models.PushSubscription{}).Where("user_id IN ? AND device_id IS NOT NULL", userIDs)
	if exceptFamilyID != "" {
		keep := tx.Model(&models.AuthSession{}).Select("user_id, device_id").
			Where("user_id IN ? AND family_id = ? AND device_id IS NOT NULL", userIDs, exceptFamilyID)
		devices = devices.Where("(user_id, device_id) NOT IN (?)", keep)
		subs = subs.Where("family_id IS DISTINCT FROM ?", exceptFamilyID)
	}
	fields := map[string]any{"trusted_until": nil}
	if resetPersonal {
		fields["is_personal"] = false
		fields["show_details_after_logout"] = false
	}
	if err := devices.Updates(fields).Error; err != nil {
		return err
	}
	// A password change may keep the current session and its push settings.
	// It still invalidates login codes on every profile of the affected owners.
	if err := invalidateOwnerLoginCodes(tx, userIDs, time.Now().UTC()); err != nil {
		return err
	}
	return subs.Update("paused", true).Error
}
