package database

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
)

// InitializeDeviceBindings runs after AutoMigrate has installed the unique
// (user_id, device_id) pair. Only a verified login or bind may supply a device ID.
func InitializeDeviceBindings(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		// Deleting a user cascades to all three tables directly. Removing an
		// individual binding must never silently remove a session or subscription.
		for _, sql := range []string{
			`DO $$
			BEGIN
				IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'auth_sessions'::regclass
					AND conname = 'fk_auth_sessions_user_device') THEN
					ALTER TABLE auth_sessions ADD CONSTRAINT fk_auth_sessions_user_device
						FOREIGN KEY (user_id, device_id) REFERENCES user_devices(user_id, device_id);
				END IF;
				IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'push_subscriptions'::regclass
					AND conname = 'fk_push_subscriptions_user_device') THEN
					ALTER TABLE push_subscriptions ADD CONSTRAINT fk_push_subscriptions_user_device
						FOREIGN KEY (user_id, device_id) REFERENCES user_devices(user_id, device_id);
				END IF;
				-- user_id on legacy push rows is nullable. A partial composite FK
				-- must not permit a device reference without an owner.
				IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'push_subscriptions'::regclass
					AND conname = 'push_device_requires_owner') THEN
					ALTER TABLE push_subscriptions ADD CONSTRAINT push_device_requires_owner
						CHECK (device_id IS NULL OR user_id IS NOT NULL);
				END IF;
			END $$`,
			`UPDATE auth_sessions SET is_personal = false WHERE device_id IS NULL AND is_personal`,
			`UPDATE push_subscriptions SET paused = true WHERE device_id IS NULL AND NOT paused`,
		} {
			if err := tx.Exec(sql).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

// SweepDeviceBindings follows the installation's subscription retention period.
// The session and push sweepers own their lifetimes. Keep the matching preference
// until both have released it, even if the user's last login was long ago.
func SweepDeviceBindings(ctx context.Context, db *gorm.DB, now time.Time, days int) error {
	if days <= 0 {
		return errors.New("device retention must be positive")
	}
	cutoff := now.UTC().AddDate(0, 0, -days)
	db = db.WithContext(ctx)
	if err := db.Exec(`DELETE FROM user_devices AS d
		WHERE GREATEST(d.last_login_at, d.created_at, d.updated_at, d.revoked_at) < ?
		  AND (d.trusted_until IS NULL OR d.trusted_until <= ?)
		  AND NOT EXISTS (SELECT 1 FROM auth_sessions AS a
			WHERE a.user_id = d.user_id AND a.device_id = d.device_id)
		  AND NOT EXISTS (SELECT 1 FROM push_subscriptions AS p
			WHERE p.user_id = d.user_id AND p.device_id = d.device_id)`, cutoff, now).Error; err != nil {
		return err
	}
	// Browser deletion cascades to its owners. Lock first and check again in a
	// fresh statement so a concurrent bind cannot be swept with an old profile.
	for {
		var ids []int
		err := db.Transaction(func(tx *gorm.DB) error {
			if err := tx.Raw(`SELECT b.id FROM browser_devices AS b
				WHERE b.last_used_at < ? AND b.created_at < ?
				AND NOT EXISTS (SELECT 1 FROM user_devices AS d WHERE d.device_id = b.id)
				ORDER BY b.id LIMIT 500 FOR UPDATE SKIP LOCKED`, cutoff, cutoff).Scan(&ids).Error; err != nil {
				return err
			}
			if len(ids) == 0 {
				return nil
			}
			return tx.Exec(`DELETE FROM browser_devices AS b WHERE b.id IN ?
				AND NOT EXISTS (SELECT 1 FROM user_devices AS d WHERE d.device_id = b.id)`, ids).Error
		})
		if err != nil || len(ids) < 500 {
			return err
		}
	}
}
