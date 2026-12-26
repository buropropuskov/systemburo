package models

// SessionPolicy хранится целиком, чтобы смена настроек не смешивала разные редакции.
type SessionPolicy struct {
	SessionHours   int `json:"session_hours"`
	WarningMinutes int `json:"warning_minutes"`
	IdleMinutes    int `json:"idle_minutes"`
	GraceMinutes   int `json:"grace_minutes"`
}

func DefaultSessionPolicy() SessionPolicy {
	return SessionPolicy{SessionHours: 16, WarningMinutes: 10, IdleMinutes: 30, GraceMinutes: 5}
}
