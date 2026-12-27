package models

import "time"

// BrowserDevice identifies a browser profile, not a person. Possession of the
// cookie is never a substitute for an authenticated session.
type BrowserDevice struct {
	ID             int       `gorm:"primaryKey" json:"-"`
	KeyHash        string    `gorm:"size:64;not null;uniqueIndex" json:"-"`
	BindingVersion string    `gorm:"size:36;not null" json:"-"`
	CreatedAt      time.Time `json:"-"`
	LastUsedAt     time.Time `gorm:"not null;index" json:"-"`
}

// UserDevice keeps independent preferences for each user of a shared profile.
type UserDevice struct {
	ID                     int           `gorm:"primaryKey"`
	UserID                 int           `gorm:"not null;uniqueIndex:uidx_user_devices_owner"`
	DeviceID               int           `gorm:"not null;uniqueIndex:uidx_user_devices_owner;index"`
	User                   User          `gorm:"constraint:OnDelete:CASCADE" json:"-"`
	Device                 BrowserDevice `gorm:"constraint:OnDelete:CASCADE" json:"-"`
	Label                  string        `gorm:"size:255;not null"`
	IsPersonal             bool          `gorm:"not null;default:false"`
	PushEnabled            bool          `gorm:"not null;default:false"`
	ShowDetailsAfterLogout bool          `gorm:"not null;default:false"`
	TrustedUntil           *time.Time
	LoginCodeVerifiedAt    *time.Time `json:"-"`
	LoginCodeValidUntil    *time.Time `json:"-"`
	RevokedAt              *time.Time
	LastLoginAt            time.Time `gorm:"not null"`
	CreatedAt              time.Time
	UpdatedAt              time.Time
}
