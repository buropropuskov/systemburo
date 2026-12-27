package models

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestLoginCodeStateIsPrivate(t *testing.T) {
	now := time.Date(2026, 12, 31, 23, 59, 0, 0, time.UTC)
	until := now.Add(10 * time.Minute)
	payload, err := json.Marshal(LoginCodeChallenge{
		ID: "challenge", UserID: 1, User: User{Username: "fixture"},
		BrowserHash: "browser", CodeHash: "digest", Attempts: 1,
		CreatedAt: now, ExpiresAt: until, UsedAt: &now,
	})
	require.NoError(t, err)
	require.JSONEq(t, "{}", string(payload))

	device := UserDevice{UserID: 1}
	before, err := json.Marshal(device)
	require.NoError(t, err)
	device.LoginCodeVerifiedAt = &now
	device.LoginCodeValidUntil = &until
	after, err := json.Marshal(device)
	require.NoError(t, err)
	require.JSONEq(t, string(before), string(after))
}
