package services

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"systemburo/internal/apperr"
	"systemburo/internal/models"
)

func createAuthSession(ctx context.Context, tx *gorm.DB, userID int, familyID string, now time.Time) error {
	policy, err := ReadSessionPolicy(ctx, tx)
	if err != nil {
		return sessionUnavailable(err)
	}
	row := models.AuthSession{UserID: userID, FamilyID: familyID, SessionPolicy: policy, LastActivityAt: now, ExpiresAt: now.Add(time.Hour * time.Duration(policy.SessionHours))}
	if err := tx.WithContext(ctx).Create(&row).Error; err != nil {
		return sessionUnavailable(err)
	}
	return nil
}

// Add both deadlines to the existing token lookup. Do not cache session state:
// an explicit logout or revocation takes effect on the next access check.
func liveSessionTokens(db *gorm.DB, now time.Time) *gorm.DB {
	return db.Joins("JOIN auth_sessions AS clock ON clock.user_id = refresh_tokens.user_id AND clock.family_id = refresh_tokens.family_id").
		Where("clock.expires_at > ? AND (clock.is_personal OR clock.last_activity_at + (clock.idle_minutes::bigint + clock.grace_minutes) * interval '1 minute' > ?)", now, now)
}

func deadlines(row models.AuthSession, now time.Time) models.SessionDeadlines {
	result := models.SessionDeadlines{ServerTime: now, ExpiresAt: row.ExpiresAt.UTC(), WarningMinutes: row.WarningMinutes, GraceMinutes: row.GraceMinutes}
	if !row.IsPersonal {
		warning := row.LastActivityAt.UTC().Add(time.Duration(row.IdleMinutes) * time.Minute)
		end := warning.Add(time.Duration(row.GraceMinutes) * time.Minute)
		result.IdleWarningAt = &warning
		result.IdleExpiresAt = &end
	}
	return result
}

func expired(d models.SessionDeadlines) bool {
	return !d.ServerTime.Before(d.ExpiresAt) || (d.IdleExpiresAt != nil && !d.ServerTime.Before(*d.IdleExpiresAt))
}

func requireAuthSession(ctx context.Context, db *gorm.DB, userID int, familyID string, now time.Time) error {
	var row models.AuthSession
	err := db.WithContext(ctx).Where("user_id = ? AND family_id = ?", userID, familyID).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return invalidSession()
	}
	if err != nil {
		return sessionCheckUnavailable(err)
	}
	if expired(deadlines(row, now)) {
		return invalidSession()
	}
	return nil
}

type SessionAction int

const (
	SessionStatus SessionAction = iota
	SessionActivity
	SessionConfirm
	SessionExtend
)

// SessionClock accepts no client-supplied user IDs, timestamps or deadlines.
type SessionClock struct{ db *gorm.DB }

func NewSessionClock(db *gorm.DB) *SessionClock { return &SessionClock{db: db} }

func (s *SessionClock) Apply(ctx context.Context, action SessionAction) (models.SessionDeadlines, error) {
	var out models.SessionDeadlines
	id, ok := SessionIdentityFromContext(ctx)
	if !ok || !validSessionBinding(id) {
		return out, invalidSession()
	}
	if id.ImpersonatedBy != nil && action != SessionStatus {
		return out, apperr.Forbidden("Завершите работу от имени другого пользователя.")
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row models.AuthSession
		q := tx.Where("user_id = ? AND family_id = ?", id.OwnerUserID, id.FamilyID)
		if action != SessionStatus {
			q = q.Clauses(clause.Locking{Strength: "UPDATE"})
		}
		err := q.Take(&row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return invalidSession()
		}
		if err != nil {
			return sessionCheckUnavailable(err)
		}
		now := time.Now().UTC()
		out = deadlines(row, now)
		if expired(out) || !now.Before(id.AccessExpiresAt) {
			return invalidSession()
		}
		if action == SessionStatus {
			if !row.PendingUpgrade || id.ImpersonatedBy != nil {
				return nil
			}
			// Old clients never call this endpoint. Only the first upgraded tab
			// gets a fresh inactivity countdown, bounded by the original deadline.
			result := tx.Model(&row).Where("pending_upgrade = true").Updates(map[string]any{"pending_upgrade": false, "last_activity_at": now})
			if result.Error != nil {
				return sessionUnavailable(result.Error)
			}
			if err := tx.Where("user_id = ? AND family_id = ?", id.OwnerUserID, id.FamilyID).Take(&row).Error; err != nil {
				return sessionCheckUnavailable(err)
			}
			out = deadlines(row, now)
			return nil
		}
		waiting := out.IdleWarningAt != nil && !now.Before(*out.IdleWarningAt)
		switch action {
		case SessionActivity:
			if waiting || row.IsPersonal {
				return nil
			}
		case SessionConfirm:
			if !waiting {
				return nil
			}
		case SessionExtend:
			if now.Before(row.ExpiresAt.Add(-time.Duration(row.WarningMinutes) * time.Minute)) {
				return apperr.Conflict("Срок продления ещё не наступил.")
			}
			row.ExpiresAt = now.Add(time.Duration(row.SessionHours) * time.Hour)
		default:
			return invalidSession()
		}
		row.LastActivityAt = now
		row.PendingUpgrade = false
		if err := tx.Model(&row).Select("expires_at", "last_activity_at", "pending_upgrade").Updates(&row).Error; err != nil {
			return sessionUnavailable(err)
		}
		out = deadlines(row, now)
		return nil
	})
	if err != nil {
		return models.SessionDeadlines{}, sessionTransactionError(err)
	}
	return out, nil
}
