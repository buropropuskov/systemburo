package models

import "time"

// AuthSession belongs to one login. Refresh token rotation preserves the family
// and must never reset either clock. The policy snapshot is fixed at login.
type AuthSession struct {
	UserID         int       `gorm:"primaryKey;autoIncrement:false;index:idx_session_device"`
	DeviceID       *int      `gorm:"index:idx_session_device" json:"-"`
	FamilyID       string    `gorm:"primaryKey;size:36"`
	User           User      `gorm:"constraint:OnDelete:CASCADE"`
	ExpiresAt      time.Time `gorm:"not null;index"`
	LastActivityAt time.Time `gorm:"not null"`
	IsPersonal     bool      `gorm:"not null;default:false"`
	PendingUpgrade bool      `gorm:"not null;default:false"`
	SessionPolicy  `gorm:"embedded"`
}

type SessionDeadlines struct {
	ServerTime     time.Time  `json:"server_time"`
	ExpiresAt      time.Time  `json:"expires_at"`
	IdleWarningAt  *time.Time `json:"idle_warning_at"`
	IdleExpiresAt  *time.Time `json:"idle_expires_at"`
	WarningMinutes int        `json:"warning_minutes"`
	GraceMinutes   int        `json:"grace_minutes"`
}
