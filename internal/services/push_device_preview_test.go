package services

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"systemburo/internal/models"
)

func TestPushSignalBoundToBrowserAndShortLived(t *testing.T) {
	s := &pushService{publicKey: "test-public", privateKey: "test-private"}
	now := time.Unix(1_800_000_000, 0).UTC()
	sub := pushRecipient{PushSubscription: models.PushSubscription{
		ID: 7, UserID: 8, BindingVersion: "browser-version", Endpoint: "private-endpoint",
	}, KeyHash: "private-browser-hash"}
	body, err := s.pushSignal(sub, 19, now)
	require.NoError(t, err)
	var message map[string]string
	require.NoError(t, json.Unmarshal(body, &message))
	require.Len(t, message, 1)
	signal := message["signal"]
	require.NotEmpty(t, signal)
	for _, value := range []string{sub.BindingVersion, sub.KeyHash, sub.Endpoint} {
		require.NotContains(t, signal, value)
	}
	claim, err := s.openPushSignal(signal, sub.KeyHash, now.Add(599*time.Second))
	require.NoError(t, err)
	require.Equal(t, pushSignalClaims{Subscription: 7, User: 8, Version: sub.BindingVersion, Notification: 19, Expires: now.Unix() + 600}, claim)
	_, err = s.openPushSignal(signal, sub.KeyHash, now.Add(600*time.Second))
	require.Error(t, err)
	_, err = s.openPushSignal(signal, "other-browser-hash", now)
	require.Error(t, err)
	for _, invalid := range []string{"", "?", "AQ", signal[1:], strings.Repeat("x", 513)} {
		_, err = s.openPushSignal(invalid, sub.KeyHash, now)
		require.Error(t, err)
	}
}

// Test-only bridge to the application's external integration fixtures.
func PushSignalForTest(s PushService, sub models.PushSubscription, keyHash string, id int) ([]byte, error) {
	return s.(*pushService).pushSignal(pushRecipient{PushSubscription: sub, KeyHash: keyHash}, id, time.Now().UTC())
}

func TestPushPreviewRedactsBackgroundEvenWithDetails(t *testing.T) {
	id := 77
	payload := PushPayload{Title: "Заявка на согласование", Type: NotificationTypeApplicationApprovalRequired,
		Message: "текст только для действующего входа", ApplicationID: &id, NotificationID: 11,
		backgroundBody: "Организация · № 123"}
	sub := pushRecipient{Trusted: true, PushSubscription: models.PushSubscription{BindingVersion: "browser-a"}}
	preview := renderPushPreview(payload, sub)
	require.Equal(t, payload.Title, preview.Title)
	require.Empty(t, preview.Body)
	require.Equal(t, "/", preview.URL)
	require.NotEmpty(t, preview.Tag)
	sub.ShowDetailsAfterLogout = true
	details := renderPushPreview(payload, sub)
	require.Equal(t, payload.backgroundBody, details.Body)
	require.Equal(t, "/", details.URL)
	require.Equal(t, preview.Tag, details.Tag)
	sub.Live = true
	live := renderPushPreview(payload, sub)
	require.Equal(t, payload.Message, live.Body)
	require.Equal(t, "/?open_application=77", live.URL)
	sub.BindingVersion = "browser-b"
	require.NotEqual(t, preview.Tag, renderPushPreview(payload, sub).Tag)
}
