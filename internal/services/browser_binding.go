package services

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"systemburo/internal/apperr"
	"systemburo/internal/models"
)

const BrowserTrustDuration = 90 * 24 * time.Hour

func NewBrowserKey() string {
	var key [32]byte
	rand.Read(key[:])
	return base64.RawURLEncoding.EncodeToString(key[:])
}

func BrowserKeyHash(raw string) string {
	h := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(h[:])
}

func browserMismatch() error {
	return apperr.Conflict("Браузер не связан с текущим входом. Войдите заново.")
}

// CurrentBrowser checks both pieces of the binding. A profile cookie alone
// cannot claim a different user's device or a revoked session.
func CurrentBrowser(ctx context.Context, tx *gorm.DB, userID int, familyID, rawKey string, lock bool) (*models.BrowserDevice, error) {
	if rawKey == "" || familyID == "" || userID <= 0 {
		return nil, browserMismatch()
	}
	q := tx.WithContext(ctx)
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	var browser models.BrowserDevice
	found := q.Where("key_hash = ?", BrowserKeyHash(rawKey)).Limit(1).Find(&browser)
	if found.Error != nil {
		return nil, sessionUnavailable(found.Error)
	}
	if found.RowsAffected == 0 {
		return nil, browserMismatch()
	}
	now := time.Now().UTC()
	var active bool
	live := liveSessionTokens(tx.WithContext(ctx).Model(&models.RefreshToken{}), now).
		Select("1").Where("clock.device_id = ? AND refresh_tokens.user_id = ? AND refresh_tokens.family_id = ? AND NOT refresh_tokens.is_revoked AND refresh_tokens.expires_at > ?", browser.ID, userID, familyID, now)
	if err := tx.WithContext(ctx).Raw("SELECT EXISTS (?)", live).Scan(&active).Error; err != nil {
		return nil, sessionUnavailable(err)
	}
	if !active {
		return nil, browserMismatch()
	}
	return &browser, nil
}

// Only the first request from a pre-migration session needs an upgrade. Never
// let an old tab replace an existing binding, or reset the session clock.
func ensureDeviceBinding(ctx context.Context, db *gorm.DB, userID int, familyID, rawKey, label, refresh string) error {
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		user, err := lockSessionUser(ctx, tx, userID)
		if err != nil {
			return err
		}
		if !user.IsActive || user.IsBanned {
			return invalidSession()
		}
		var current models.AuthSession
		found := tx.Where("user_id = ? AND family_id = ?", userID, familyID).Limit(1).Find(&current)
		if found.Error != nil {
			return sessionUnavailable(found.Error)
		}
		if found.RowsAffected != 1 {
			return invalidSession()
		}
		if current.DeviceID != nil {
			_, err = CurrentBrowser(ctx, tx, userID, familyID, rawKey, false)
			return err
		}
		now := time.Now().UTC()
		owner, err := sessionFamilyFromRefresh(ctx, tx, userID, refresh, now)
		if err != nil {
			return err
		}
		if owner == "" || owner != familyID || rawKey == "" {
			return browserMismatch()
		}
		// The key for a legacy login must be freshly issued by the server.
		var exists int64
		if err := tx.Model(&models.BrowserDevice{}).Where("key_hash = ?", BrowserKeyHash(rawKey)).Count(&exists).Error; err != nil {
			return sessionUnavailable(err)
		}
		if exists != 0 {
			return browserMismatch()
		}
		if err := BindDeviceLogin(ctx, tx, userID, familyID, rawKey, label, now); err != nil {
			return sessionUnavailable(err)
		}
		return nil
	})
}
