package services

import (
	"testing"

	"github.com/stretchr/testify/require"

	"systemburo/internal/models"
)

func TestApplicationPolicyRevision(t *testing.T) {
	settings := &models.PDConsentSettings{Version: 7, Text: "Прежний текст"}
	legacy := applicationConfirmationDocument(settings)
	require.Nil(t, legacy.PublicationID)
	require.Equal(t, settings.Text, legacy.Text)
	require.NotEmpty(t, legacy.Hash)
	shown := models.PDConsentRevision{Version: 7, Hash: legacy.Hash}
	require.True(t, matchesApplicationRevision(legacy, shown))

	// Even an identical text and version must be confirmed again after publication.
	settings.Policy = &models.PublishedDocument{ID: 42, Version: 7, Text: legacy.Text, Hash: legacy.Hash}
	settings.Text, settings.Version = "Личное согласие", 8
	policy := applicationConfirmationDocument(settings)
	require.Equal(t, legacy.Text, policy.Text)
	require.False(t, matchesApplicationRevision(policy, shown))
	validID, otherID := 42, 43
	shown.PublicationID = &validID
	require.True(t, matchesApplicationRevision(policy, shown))
	require.False(t, matchesApplicationRevision(legacy, shown))

	wrong := shown
	wrong.PublicationID = &otherID
	require.False(t, matchesApplicationRevision(policy, wrong))
	wrong = shown
	wrong.Version++
	require.False(t, matchesApplicationRevision(policy, wrong))
	wrong = shown
	wrong.Hash = "другой хеш"
	require.False(t, matchesApplicationRevision(policy, wrong))

	settings.Policy.Text = ""
	require.False(t, matchesApplicationRevision(applicationConfirmationDocument(settings), shown))
}
