package database

import (
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"systemburo/internal/models"
)

// InitializeAuthSessions gives live pre-upgrade families one bounded transition.
// A restart must never recreate a missing session or move its deadlines.
func InitializeAuthSessions(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		marker := models.SystemSetting{Key: "migration.auth_sessions_v1", Value: "true", Type: "bool"}
		r := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "key"}}, DoNothing: true}).Create(&marker)
		if r.Error != nil || r.RowsAffected == 0 {
			return r.Error
		}
		p := models.DefaultSessionPolicy()
		return tx.Exec(`INSERT INTO auth_sessions
  (user_id,family_id,expires_at,last_activity_at,is_personal,pending_upgrade,session_hours,warning_minutes,idle_minutes,grace_minutes)
  SELECT DISTINCT t.user_id,t.family_id, CURRENT_TIMESTAMP + ?::bigint * interval '1 hour', CURRENT_TIMESTAMP, false,true,?::bigint,?::bigint,?::bigint,?::bigint
  FROM refresh_tokens t JOIN users u ON u.id=t.user_id
  WHERE t.family_id <> '' AND NOT t.is_revoked AND t.expires_at > CURRENT_TIMESTAMP
  ON CONFLICT (user_id,family_id) DO NOTHING`, p.SessionHours, p.SessionHours, p.WarningMinutes, p.IdleMinutes, p.GraceMinutes).Error
	})
}
