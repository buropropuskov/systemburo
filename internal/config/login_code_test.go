package config

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestLoginCodeDeliveryConfiguration(t *testing.T) {
	var c Config
	require.NoError(t, c.validateMail())
	c.LoginEmailCode = true
	require.Error(t, c.validateMail())
	c.SMTPHost = "smtp.example.invalid"
	c.SMTPPort = 587
	c.SMTPFrom = "test@example.invalid"
	c.SMTPTimeoutSec = 10
	c.SMTPRatePerHour = 10
	c.MailRetryAttempts = 3
	c.MailWorkerTick = time.Minute
	c.SMTPTLSMode = "none"
	require.Error(t, c.validateMail())
	c.SMTPTLSMode = "starttls"
	require.NoError(t, c.validateMail())
}
