package services

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"systemburo/internal/apperr"
	"systemburo/internal/models"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type DeviceService struct{ db *gorm.DB }

func NewDeviceService(db *gorm.DB) *DeviceService { return &DeviceService{db: db} }

func (s *DeviceService) EnsureBinding(ctx context.Context, userID int, familyID, rawKey, label, refresh string) error {
	return ensureDeviceBinding(ctx, s.db, userID, familyID, rawKey, label, refresh)
}

func authorizeDeviceAdmin(ctx context.Context, tx *gorm.DB, actor, target *models.User) error {
	if actor.ID == target.ID {
		return apperr.Forbidden("Управляйте своими устройствами в личном кабинете")
	}
	if !actor.IsAdmin && !actor.IsSuperAdmin {
		return apperr.Forbidden("Недостаточно прав для управления устройствами")
	}
	if err := checkAdminTargetRank(actor, target, false); err != nil {
		return apperr.Forbidden("Устройствами администратора управляет только суперадминистратор")
	}
	set, err := NewPermissionResolver(tx).ResolveFresh(ctx, actor.ID)
	if err != nil {
		return sessionCheckUnavailable(err)
	}
	if !set.Has(KeyPageAdminUsers) || !set.Has(KeyDevicesRevoke) {
		return apperr.Forbidden("Недостаточно прав для управления устройствами")
	}
	return nil
}

// Lock the owners before touching browsers, preferences, tokens or push bindings.
// Repeat the session check inside the lock after a concurrent logout or revoke.
func (s *DeviceService) withOwner(ctx context.Context, actorID, targetID int, familyID string, admin bool, fn func(*gorm.DB) error) error {
	if actorID <= 0 || targetID <= 0 || familyID == "" || (!admin && actorID != targetID) {
		return invalidSession()
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		actor, target, err := lockAdminTarget(ctx, tx, actorID, targetID)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		if !actor.IsActive || actor.IsBanned || (actor.LockedUntil != nil && actor.LockedUntil.After(now)) {
			return apperr.Forbidden("Учётная запись недоступна")
		}
		if admin {
			if err := authorizeDeviceAdmin(ctx, tx, actor, target); err != nil {
				return err
			}
		}
		live := liveSessionTokens(tx.Model(&models.RefreshToken{}), now).Select("1").
			Where("refresh_tokens.user_id = ? AND refresh_tokens.family_id = ? AND NOT refresh_tokens.is_revoked AND refresh_tokens.expires_at > ?", actorID, familyID, now)
		var ok bool
		if err := tx.Raw("SELECT EXISTS (?)", live).Scan(&ok).Error; err != nil {
			return err
		}
		if !ok {
			return invalidSession()
		}
		return fn(tx)
	})
	if err != nil {
		return sessionTransactionError(err)
	}
	return nil
}

func (s *DeviceService) List(ctx context.Context, userID int, familyID, rawKey string) ([]models.DeviceView, error) {
	out := make([]models.DeviceView, 0)
	err := s.withOwner(ctx, userID, userID, familyID, false, func(tx *gorm.DB) error {
		var currentID int
		if rawKey != "" {
			browser, err := CurrentBrowser(ctx, tx, userID, familyID, rawKey, false)
			if err != nil {
				return err
			}
			currentID = browser.ID
		}
		return deviceRows(ctx, tx, userID, currentID, &out)
	})
	return out, err
}

func (s *DeviceService) AdminList(ctx context.Context, actorID, targetID int, familyID string) ([]models.AdminDeviceView, error) {
	out := make([]models.AdminDeviceView, 0)
	err := s.withOwner(ctx, actorID, targetID, familyID, true, func(tx *gorm.DB) error {
		return deviceRows(ctx, tx, targetID, 0, &out)
	})
	return out, err
}

// Share the eligibility check with delivery, including idle timeout, family,
// binding version and the explicit exception for trusted personal profiles.
func deviceRows(ctx context.Context, tx *gorm.DB, userID, currentID int, out any) error {
	now := time.Now().UTC()
	live := liveSessionTokens(tx.Model(&models.RefreshToken{}), now).Select("1").
		Where("refresh_tokens.user_id = d.user_id AND clock.device_id = d.device_id AND NOT refresh_tokens.is_revoked AND refresh_tokens.expires_at > ?", now)
	recipients := (&pushService{db: tx}).pushRecipients(ctx, now).Where("push_subscriptions.user_id = ?", userID)
	return tx.Table("user_devices AS d").
		Select(`d.id, d.label, d.is_personal, d.push_enabled, d.show_details_after_logout, d.trusted_until, d.last_login_at,
			d.device_id = ? AS current, EXISTS (?) AS session_active,
			EXISTS (SELECT 1 FROM (?) AS eligible WHERE eligible.device_id = d.device_id AND (eligible.live OR eligible.trusted)) AS push_active`, currentID, live, recipients).
		Where("d.user_id = ? AND d.revoked_at IS NULL", userID).
		Order("d.last_login_at DESC, d.id DESC").Scan(out).Error
}

func deviceAudit(ctx context.Context, tx *gorm.DB, actorID int, d *models.UserDevice, action string) error {
	return NewAuditRecorder(tx).Record(ctx, tx, models.AuditEntityUser, &d.UserID, action, &actorID, map[string]any{
		"user_device_id": d.ID, "result": "success",
	})
}

func lockedPreference(tx *gorm.DB, userID, deviceID int) (*models.UserDevice, error) {
	var pref models.UserDevice
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("user_id = ? AND device_id = ? AND revoked_at IS NULL", userID, deviceID).Take(&pref).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, apperr.NotFound("Устройство не найдено")
	}
	return &pref, err
}

func (s *DeviceService) Update(ctx context.Context, userID int, familyID, rawKey string, personal, details bool) error {
	if details && !personal {
		return apperr.Validation("Подробности после выхода доступны только на личном устройстве")
	}
	return s.withOwner(ctx, userID, userID, familyID, false, func(tx *gorm.DB) error {
		browser, err := CurrentBrowser(ctx, tx, userID, familyID, rawKey, true)
		if err != nil {
			return err
		}
		pref, err := lockedPreference(tx, userID, browser.ID)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		var trust *time.Time
		if personal {
			until := pref.LastLoginAt.Add(BrowserTrustDuration)
			if !until.After(now) {
				return apperr.Conflict("Для подтверждения личного устройства войдите заново")
			}
			trust = &until
		} else if pref.IsPersonal {
			if err := invalidateDeviceLoginCode(tx, userID, *browser, now); err != nil {
				return err
			}
		}
		if err := tx.Model(pref).Updates(map[string]any{"is_personal": personal, "show_details_after_logout": details, "trusted_until": trust}).Error; err != nil {
			return err
		}
		// Switching back to shared starts its idle timer here. Never restart
		// the hard deadline or refresh-token lifetime.
		session := tx.Model(&models.AuthSession{}).Where("user_id = ? AND family_id = ? AND device_id = ?", userID, familyID, browser.ID).
			Updates(map[string]any{"is_personal": personal, "last_activity_at": now})
		if session.Error != nil {
			return session.Error
		}
		if session.RowsAffected != 1 {
			return invalidSession()
		}
		version := uuid.NewString()
		if err := tx.Model(browser).Update("binding_version", version).Error; err != nil {
			return err
		}
		if err := tx.Model(&models.PushSubscription{}).Where("device_id = ? AND user_id = ?", browser.ID, userID).
			Updates(map[string]any{"binding_version": version, "family_id": familyID, "paused": !pref.PushEnabled}).Error; err != nil {
			return err
		}
		return deviceAudit(ctx, tx, userID, pref, "device_mode_changed")
	})
}

func deviceLabel(label string) (string, error) {
	if !utf8.ValidString(label) || utf8.RuneCountInString(label) > 64 ||
		strings.IndexFunc(label, func(r rune) bool { return unicode.IsControl(r) || unicode.In(r, unicode.Cf, unicode.Zl, unicode.Zp) }) >= 0 {
		return "", apperr.Validation("Введите название устройства до 64 символов без управляющих знаков")
	}
	label = strings.TrimSpace(label)
	if label == "" {
		return "", apperr.Validation("Введите название устройства")
	}
	return label, nil
}

func (s *DeviceService) Action(ctx context.Context, userID int, familyID string, id int, action, label string) error {
	switch action {
	case "rename":
		var err error
		label, err = deviceLabel(label)
		if err != nil {
			return err
		}
	case "disable-push", "end-session", "revoke":
	default:
		return apperr.NotFound("Действие не найдено")
	}
	return s.withOwner(ctx, userID, userID, familyID, false, func(tx *gorm.DB) error {
		return changeOwnedDevice(ctx, tx, userID, userID, id, action, label)
	})
}

func (s *DeviceService) AdminRevoke(ctx context.Context, actorID, targetID int, familyID string, id int) error {
	return s.withOwner(ctx, actorID, targetID, familyID, true, func(tx *gorm.DB) error {
		return changeOwnedDevice(ctx, tx, actorID, targetID, id, "revoke", "")
	})
}

func changeOwnedDevice(ctx context.Context, tx *gorm.DB, actorID, userID, id int, action, label string) error {
	// Resolve the public preference ID only within this account. Lock the
	// browser before the preference, in the same order as sign-in.
	var browser models.BrowserDevice
	err := tx.Raw(`SELECT b.* FROM browser_devices b JOIN user_devices d ON d.device_id=b.id
		WHERE d.id=? AND d.user_id=? AND d.revoked_at IS NULL FOR UPDATE OF b`, id, userID).Scan(&browser).Error
	if err != nil {
		return err
	}
	if browser.ID == 0 {
		return apperr.NotFound("Устройство не найдено")
	}
	d, err := lockedPreference(tx, userID, browser.ID)
	if err != nil {
		return err
	}
	if d.ID != id {
		return apperr.NotFound("Устройство не найдено")
	}
	if action == "rename" {
		if err := tx.Model(d).Update("label", label).Error; err != nil {
			return err
		}
		return deviceAudit(ctx, tx, actorID, d, "device_renamed")
	}
	now := time.Now().UTC()
	if action == "end-session" || action == "revoke" {
		families := tx.Model(&models.AuthSession{}).Select("family_id").Where("user_id = ? AND device_id = ?", userID, d.DeviceID)
		if err := tx.Model(&models.RefreshToken{}).Where("user_id = ? AND family_id IN (?) AND NOT is_revoked", userID, families).
			Updates(map[string]any{"is_revoked": true, "revoked_at": now}).Error; err != nil {
			return err
		}
		if err := invalidateDeviceLoginCode(tx, userID, browser, now); err != nil {
			return err
		}
	}
	auditAction := "device_session_ended"
	version := uuid.NewString()
	binding := map[string]any{"paused": true, "binding_version": version}
	switch action {
	case "revoke", "disable-push":
		updates := map[string]any{"push_enabled": false}
		auditAction = "device_push_disabled"
		if action == "revoke" {
			updates["revoked_at"] = now
			updates["is_personal"] = false
			updates["show_details_after_logout"] = false
			updates["trusted_until"] = nil
			auditAction = "device_revoked"
			if actorID != userID {
				auditAction = "device_admin_revoked"
			}
		}
		if err := tx.Model(d).Updates(updates).Error; err != nil {
			return err
		}
	case "end-session":
		if d.IsPersonal && d.PushEnabled && d.TrustedUntil != nil && d.TrustedUntil.After(now) {
			// Preserve delivery, but never reactivate a previously paused profile.
			delete(binding, "paused")
		}
	default:
		return apperr.NotFound("Действие не найдено")
	}
	// Invalidate outstanding signals only for the current subscription owner.
	// An off-duty account must not rotate a colleague's active binding.
	sub := tx.Model(&models.PushSubscription{}).Where("user_id = ? AND device_id = ? AND binding_version = ?", userID, d.DeviceID, browser.BindingVersion).
		Updates(binding)
	if sub.Error != nil {
		return sub.Error
	}
	if sub.RowsAffected > 0 {
		if err := tx.Model(&browser).Update("binding_version", version).Error; err != nil {
			return err
		}
	}
	return deviceAudit(ctx, tx, actorID, d, auditAction)
}
