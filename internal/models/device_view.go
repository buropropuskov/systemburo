package models

import "time"

// DeviceView uses the owner's preference ID. The browser ID, key and push
// credentials are deliberately not part of either response.
type DeviceView struct {
	ID                     int        `json:"id"`
	Label                  string     `json:"label"`
	Current                bool       `json:"current"`
	IsPersonal             bool       `json:"is_personal"`
	PushEnabled            bool       `json:"push_enabled"`
	ShowDetailsAfterLogout bool       `json:"show_details_after_logout"`
	TrustedUntil           *time.Time `json:"trusted_until"`
	LastLoginAt            time.Time  `json:"last_login_at"`
	SessionActive          bool       `json:"session_active"`
	PushActive             bool       `json:"push_active"`
}

type AdminDeviceView struct {
	ID            int       `json:"id"`
	Label         string    `json:"label"`
	IsPersonal    bool      `json:"is_personal"`
	LastLoginAt   time.Time `json:"last_login_at"`
	SessionActive bool      `json:"session_active"`
	PushActive    bool      `json:"push_active"`
}
