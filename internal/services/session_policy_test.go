package services

import (
	"math"
	"strings"
	"testing"
	"time"

	"systemburo/internal/models"

	"github.com/stretchr/testify/require"
)

func TestSessionPolicyDurationBounds(t *testing.T) {
	const maxMinutes = int(math.MaxInt64 / time.Minute)
	p := models.SessionPolicy{SessionHours: 1, WarningMinutes: 59, IdleMinutes: 1, GraceMinutes: maxMinutes - 61}
	require.NoError(t, validateSessionPolicy(p))
	p.GraceMinutes++
	require.Error(t, validateSessionPolicy(p))

	for _, value := range []int{0, -1, math.MaxInt} {
		p = models.DefaultSessionPolicy()
		p.SessionHours = value
		require.Error(t, validateSessionPolicy(p))
		p = models.DefaultSessionPolicy()
		p.WarningMinutes = value
		require.Error(t, validateSessionPolicy(p))
		p = models.DefaultSessionPolicy()
		p.IdleMinutes = value
		require.Error(t, validateSessionPolicy(p))
		p = models.DefaultSessionPolicy()
		p.GraceMinutes = value
		require.Error(t, validateSessionPolicy(p))
	}
}

func TestSessionPolicyRejectsInvalidDocument(t *testing.T) {
	const valid = `{"session_hours":1,"warning_minutes":59,"idle_minutes":30,"grace_minutes":5}`
	for _, input := range []string{
		"", "null", "{}", valid + "{}", valid + " trailing",
		`{"session_hours":1,"warning_minutes":60,"idle_minutes":30,"grace_minutes":5}`,
		`{"session_hours":1,"warning_minutes":10,"idle_minutes":30}`,
		`{"session_hours":1.5,"warning_minutes":10,"idle_minutes":30,"grace_minutes":5}`,
		`{"session_hours":"1","warning_minutes":10,"idle_minutes":30,"grace_minutes":5}`,
		`{"session_hours":1,"warning_minutes":10,"idle_minutes":30,"grace_minutes":5,"extra":1}`,
	} {
		_, err := DecodeSessionPolicy(strings.NewReader(input))
		require.Error(t, err, "input: %s", input)
	}
}
