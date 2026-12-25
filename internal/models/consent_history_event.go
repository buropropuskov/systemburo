package models

import (
	"encoding/json"
	"time"
)

// ConsentHistoryEvent exists only until the corresponding user history entry
// commits. Keep actor IDs like audit_log, independent of user deletion.
type ConsentHistoryEvent struct {
	ID            int             `gorm:"primaryKey"`
	UserID        int             `gorm:"not null"`
	ActorID       int             `gorm:"not null"`
	Action        string          `gorm:"size:64;not null"`
	Details       json.RawMessage `gorm:"type:jsonb;not null"`
	OccurredAt    time.Time       `gorm:"not null"`
	Attempts      int             `gorm:"not null;default:0"`
	NextAttemptAt time.Time       `gorm:"not null;index"`
}
