package models

import "time"

// LoginCodeChallenge belongs to one user and browser. Only the keyed digest
// of the code is stored. The login handler builds its own public response.
type LoginCodeChallenge struct {
	ID          string     `gorm:"type:uuid;primaryKey" json:"-"`
	UserID      int        `gorm:"not null;index:idx_login_code_user_created,priority:1" json:"-"`
	User        User       `gorm:"constraint:OnDelete:CASCADE" json:"-"`
	BrowserHash string     `gorm:"size:64;not null;index:idx_login_code_open_browser,where:used_at IS NULL" json:"-"`
	CodeHash    string     `gorm:"size:64;not null" json:"-"`
	CreatedAt   time.Time  `gorm:"not null;index:idx_login_code_user_created,priority:2" json:"-"`
	ExpiresAt   time.Time  `gorm:"not null;index" json:"-"`
	UsedAt      *time.Time `json:"-"`
	Attempts    int        `gorm:"not null;default:0" json:"-"`
}
