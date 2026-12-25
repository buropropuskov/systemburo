package services

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"systemburo/internal/models"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Only metadata needed by the history is retained. Capture impersonation here,
// while the original request is still available, never from the retrying worker.
func queueConsentHistory(tx *gorm.DB, consent *models.PDConsent, actorID int, action string, at time.Time) (int, error) {
	details := map[string]any{"consent_type": consent.ConsentType, "version": consent.DocumentVersion, "consent_id": consent.ID}
	if actorID != consent.UserID {
		details["by_admin"] = true
	}
	entry, err := buildAuditLogEntry(tx.Statement.Context, models.AuditEntityUser, &consent.UserID, action, &actorID, details)
	if err != nil {
		return 0, err
	}
	event := models.ConsentHistoryEvent{UserID: consent.UserID, ActorID: actorID, Action: action, Details: entry.Details, OccurredAt: at, NextAttemptAt: at}
	if err = tx.Create(&event).Error; err != nil {
		return 0, fmt.Errorf("queue consent history: %w", err)
	}
	return event.ID, nil
}

// The insert and removal commit together. Another process can only claim a
// rolled-back event. The fast path never waits for a worker holding this row.
func deliverConsentEvent(ctx context.Context, db *gorm.DB, id int) error {
	var event models.ConsentHistoryEvent
	attempt, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	err := db.WithContext(attempt).Transaction(func(tx *gorm.DB) error {
		result := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Where("id = ? AND next_attempt_at <= ?", id, time.Now().UTC()).Limit(1).Find(&event)
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		entry := models.AuditLog{EntityType: models.AuditEntityUser, EntityID: &event.UserID, ActorUserID: &event.ActorID, Action: event.Action, Details: event.Details, CreatedAt: event.OccurredAt}
		if err := tx.Create(&entry).Error; err != nil {
			return err
		}
		deleted := tx.Delete(&event)
		if deleted.Error != nil {
			return deleted.Error
		}
		if deleted.RowsAffected != 1 {
			return errors.New("consent history event not removed")
		}
		return nil
	})
	if err == nil || event.ID == 0 {
		return err
	}
	// A failed INSERT may abort the entire transaction. Never recreate the event
	// if another process already delivered it or the commit result was ambiguous.
	delay := time.Second * 15 << min(event.Attempts, 6)
	retryCtx, stop := context.WithTimeout(ctx, time.Second)
	defer stop()
	retry := db.WithContext(retryCtx).Model(&models.ConsentHistoryEvent{}).Where("id = ? AND attempts = ?", event.ID, event.Attempts).
		Updates(map[string]any{"attempts": event.Attempts + 1, "next_attempt_at": time.Now().UTC().Add(delay)})
	return errors.Join(err, retry.Error)
}

func tryConsentHistory(ctx context.Context, db *gorm.DB, id int) {
	if id == 0 {
		return
	}
	if err := deliverConsentEvent(ctx, db, id); err != nil {
		slog.Warn("Запись истории согласия отложена", "event_id", id)
	}
}

// DeliverConsentHistory processes a bounded batch, including events left by
// another server or by a request cancelled after commit.
func DeliverConsentHistory(ctx context.Context, db *gorm.DB) error {
	var ids []int
	if err := db.WithContext(ctx).Model(&models.ConsentHistoryEvent{}).Where("next_attempt_at <= ?", time.Now().UTC()).
		Order("next_attempt_at, id").Limit(100).Pluck("id", &ids).Error; err != nil {
		return err
	}
	var first error
	for _, id := range ids {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := deliverConsentEvent(ctx, db, id); err != nil && first == nil {
			first = err
		}
	}
	return first
}

func RunConsentHistoryWorker(ctx context.Context, db *gorm.DB) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		batch, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := DeliverConsentHistory(batch, db)
		cancel()
		if err != nil && ctx.Err() == nil {
			slog.Warn("Не все события истории согласий обработаны. Запись будет повторена")
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
