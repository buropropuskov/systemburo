package services_test

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"testing"
	"time"

	"systemburo/internal/apperr"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

const loginCodeRecipient = "login-code-test@example.invalid"

var loginDigits = regexp.MustCompile(`\b[0-9]{6}\b`)

// Keep only the digits needed by the next request. Never dump a message, a
// request or a token pair on assertion failure.
type loginCodeMailbox struct {
	t     *testing.T
	calls int
	code  string
	err   error
}

func (m *loginCodeMailbox) Enabled() bool { return true }

func (m *loginCodeMailbox) SendNow(_ context.Context, msg services.MailMessage) error {
	m.t.Helper()
	m.calls++
	require.True(m.t, msg.To == loginCodeRecipient, "unexpected recipient")
	m.code = loginDigits.FindString(msg.Body)
	require.True(m.t, m.code != "", "expected six digits in the message")
	return m.err
}

func (m *loginCodeMailbox) Enqueue(context.Context, *gorm.DB, services.MailMessage) error {
	m.t.Fatal("login codes must never enter the mail queue")
	return nil
}

func (m *loginCodeMailbox) ProcessQueue(context.Context) (int, int) {
	m.t.Fatal("login must not run a mail worker")
	return 0, 0
}

type loginCodeFixture struct {
	db     *gorm.DB
	auth   services.AuthService
	mail   *loginCodeMailbox
	userID int
	meta   services.RequestMeta
	start  models.LoginRequest
}

func newLoginCodeFixture(t *testing.T) *loginCodeFixture {
	t.Helper()
	_, db, cleanup := testutil.SetupTestApp(t)
	t.Cleanup(cleanup)
	tx := db.Begin()
	require.NoError(t, tx.Error)
	t.Cleanup(func() { require.NoError(t, tx.Rollback().Error) })

	start := models.LoginRequest{Username: "test_login_code", Password: "synthetic-login-password"}
	email := loginCodeRecipient
	user := models.User{Username: start.Username, Password: services.HashPassword(start.Password), Email: &email, TypeID: 1, IsActive: true}
	require.NoError(t, tx.Create(&user).Error)
	mail := &loginCodeMailbox{t: t}
	return &loginCodeFixture{
		db: tx, mail: mail, userID: user.ID, start: start,
		auth: services.NewAuthService(tx, testutil.TestJWTSecret, testutil.TestJWTRefreshSecret,
			15*time.Minute, 168*time.Hour, services.WithLoginCodes(mail)),
		meta: services.RequestMeta{IPAddress: "192.0.2.31", BrowserKey: services.NewBrowserKey(), UserAgent: "Firefox/100"},
	}
}

func (f *loginCodeFixture) prompt(t *testing.T, req models.LoginRequest, state string) *models.LoginCodePrompt {
	t.Helper()
	out, err := f.auth.Login(t.Context(), req, &f.meta)
	require.True(t, err == nil, "expected %s, got login error %T", state, err)
	require.NotNil(t, out)
	require.NotNil(t, out.LoginCode)
	require.True(t, *out == (models.LoginResponse{LoginCode: out.LoginCode}), "premature credentials or profile data")
	p := out.LoginCode
	require.Equal(t, state, p.State)
	require.True(t, p.MaskedEmail != "" && !strings.Contains(p.MaskedEmail, loginCodeRecipient), "mail address must be masked")
	return p
}

func (f *loginCodeFixture) signedIn(t *testing.T, req models.LoginRequest) *models.LoginResponse {
	t.Helper()
	out, err := f.auth.Login(t.Context(), req, &f.meta)
	require.True(t, err == nil, "unexpected login error %T", err)
	require.NotNil(t, out)
	require.True(t, out.LoginCode == nil && out.Token != "" && out.RefreshToken != "", "expected both tokens")
	return out
}

func (f *loginCodeFixture) rejected(t *testing.T, req models.LoginRequest, meta services.RequestMeta) {
	t.Helper()
	out, err := f.auth.Login(t.Context(), req, &meta)
	if err != nil {
		require.True(t, out == nil, "error with a login response")
		return
	}
	require.True(t, out != nil && out.LoginCode != nil && *out == (models.LoginResponse{LoginCode: out.LoginCode}),
		"expected a rejection or an intermediate response")
}

func (f *loginCodeFixture) checkLogins(t *testing.T, completed int64) *time.Time {
	t.Helper()
	var user models.User
	require.NoError(t, f.db.Select("id", "last_login_at").First(&user, f.userID).Error)
	require.Equal(t, completed > 0, user.LastLoginAt != nil, "last_login_at")
	for _, row := range []any{&models.AuthSession{}, &models.RefreshToken{}} {
		var count int64
		require.NoError(t, f.db.Model(row).Where("user_id = ?", f.userID).Count(&count).Error)
		require.Equal(t, completed, count, "%T", row)
	}
	var successes int64
	require.NoError(t, f.db.Model(&models.AuthEvent{}).
		Where("user_id = ? AND event_type = ?", f.userID, models.AuthEventLoginSuccess).Count(&successes).Error)
	require.Equal(t, completed, successes, "successful login events")
	return user.LastLoginAt
}

func (f *loginCodeFixture) challenge(t *testing.T, id string) models.LoginCodeChallenge {
	t.Helper()
	var row models.LoginCodeChallenge
	require.NoError(t, f.db.Where("user_id = ? AND id = ?", f.userID, id).Take(&row).Error)
	return row
}

func (f *loginCodeFixture) issue(t *testing.T) models.LoginRequest {
	t.Helper()
	p := f.prompt(t, f.start, "sent")
	require.Equal(t, 1, f.mail.calls)
	require.NoError(t, uuid.Validate(p.ChallengeID))
	require.Positive(t, p.ExpiresIn)
	require.LessOrEqual(t, p.ExpiresIn, 300)
	require.Positive(t, p.ResendAfter)
	require.LessOrEqual(t, p.ResendAfter, 60)
	row := f.challenge(t, p.ChallengeID)
	require.Equal(t, services.BrowserKeyHash(f.meta.BrowserKey), row.BrowserHash)
	require.True(t, len(row.CodeHash) == 64, "expected a digest")
	require.Equal(t, 5*time.Minute, row.ExpiresAt.Sub(row.CreatedAt))
	require.Nil(t, row.UsedAt)
	require.Zero(t, row.Attempts)
	f.checkLogins(t, 0)
	req := f.start
	req.ChallengeID, req.Code = p.ChallengeID, f.mail.code
	return req
}

// Move both timestamps together, keeping the five-minute lifetime intact.
func (f *loginCodeFixture) age(t *testing.T, id string, by time.Duration) {
	t.Helper()
	row := f.challenge(t, id)
	require.NoError(t, f.db.Model(&row).Updates(map[string]any{
		"created_at": row.CreatedAt.Add(-by), "expires_at": row.ExpiresAt.Add(-by),
	}).Error)
}

func wrongLoginCode(req models.LoginRequest) models.LoginRequest {
	digits := []byte(req.Code)
	digits[0] = '0' + (digits[0]-'0'+1)%10
	req.Code = string(digits)
	return req
}

func TestLoginCodeDisabledByDefault(t *testing.T) {
	f := newLoginCodeFixture(t)
	f.auth = services.NewAuthService(f.db, testutil.TestJWTSecret, testutil.TestJWTRefreshSecret, 15*time.Minute, 168*time.Hour)
	f.signedIn(t, f.start)
	f.checkLogins(t, 1)
	var count int64
	require.NoError(t, f.db.Model(&models.LoginCodeChallenge{}).Where("user_id = ?", f.userID).Count(&count).Error)
	require.Zero(t, count)
}

func TestLoginCodeVerificationAndReplay(t *testing.T) {
	f := newLoginCodeFixture(t)
	req := f.issue(t)
	invalid := f.prompt(t, wrongLoginCode(req), "invalid")
	require.Equal(t, req.ChallengeID, invalid.ChallengeID)
	require.Equal(t, 1, f.challenge(t, req.ChallengeID).Attempts)
	f.checkLogins(t, 0)

	f.signedIn(t, req)
	require.NotNil(t, f.challenge(t, req.ChallengeID).UsedAt)
	lastLogin := f.checkLogins(t, 1)
	f.rejected(t, req, f.meta)
	require.Equal(t, lastLogin, f.checkLogins(t, 1))
}

func TestLoginCodeRequiresPasswordAndOriginalBrowser(t *testing.T) {
	f := newLoginCodeFixture(t)
	wrong := f.start
	wrong.Password += "-wrong"
	f.rejected(t, wrong, f.meta)
	require.Zero(t, f.mail.calls)

	req := f.issue(t)
	other := f.meta
	other.BrowserKey = services.NewBrowserKey()
	f.rejected(t, req, other)
	wrong.ChallengeID, wrong.Code = req.ChallengeID, req.Code
	f.rejected(t, wrong, f.meta)
	f.checkLogins(t, 0)
	require.Equal(t, 1, f.mail.calls)
	f.signedIn(t, req)
}

func TestLoginCodeBoundToOwner(t *testing.T) {
	f := newLoginCodeFixture(t)
	req := f.issue(t)
	// Both passwords are valid. Only the username changes.
	email := "second-login-code@example.invalid"
	other := models.User{Username: "test_login_code_other", Password: services.HashPassword(req.Password), Email: &email, TypeID: 1, IsActive: true}
	require.NoError(t, f.db.Create(&other).Error)
	wrong := req
	wrong.Username = other.Username
	f.rejected(t, wrong, f.meta)
	f.checkLogins(t, 0)
	second := *f
	second.userID = other.ID
	second.checkLogins(t, 0)
	f.signedIn(t, req)
}

func TestLoginCodeLogoutKeepsOnlyOriginalProfileAndDeadline(t *testing.T) {
	f := newLoginCodeFixture(t)
	req := f.issue(t)
	first := f.signedIn(t, req)
	var before models.UserDevice
	require.NoError(t, f.db.Where("user_id = ?", f.userID).Take(&before).Error)
	require.NotNil(t, before.LoginCodeVerifiedAt)
	require.NotNil(t, before.LoginCodeValidUntil)
	require.Equal(t, 10*time.Minute, before.LoginCodeValidUntil.Sub(*before.LoginCodeVerifiedAt))

	require.NoError(t, f.auth.Logout(t.Context(), f.start.Username, models.LogoutRequest{RefreshToken: first.RefreshToken}, &f.meta))
	var live int64
	require.NoError(t, f.db.Model(&models.RefreshToken{}).Where("user_id = ? AND NOT is_revoked", f.userID).Count(&live).Error)
	require.Zero(t, live)
	f.signedIn(t, f.start)
	require.Equal(t, 1, f.mail.calls)
	var after models.UserDevice
	require.NoError(t, f.db.First(&after, before.ID).Error)
	require.Equal(t, before.LoginCodeVerifiedAt, after.LoginCodeVerifiedAt)
	require.Equal(t, before.LoginCodeValidUntil, after.LoginCodeValidUntil)

	lastLogin := f.checkLogins(t, 2)
	f.age(t, req.ChallengeID, 61*time.Second)
	f.meta.BrowserKey = services.NewBrowserKey()
	f.prompt(t, f.start, "sent")
	require.Equal(t, 2, f.mail.calls)
	require.Equal(t, lastLogin, f.checkLogins(t, 2))
}

func TestLoginCodeFiveFailuresLockEvenCorrectCode(t *testing.T) {
	f := newLoginCodeFixture(t)
	req := f.issue(t)
	wrong := wrongLoginCode(req)
	for range 4 {
		f.prompt(t, wrong, "invalid")
	}
	f.prompt(t, wrong, "locked")
	require.Equal(t, 5, f.challenge(t, req.ChallengeID).Attempts)
	f.prompt(t, req, "locked")
	f.checkLogins(t, 0)
	require.Equal(t, 1, f.mail.calls)
}

func TestLoginCodeExpired(t *testing.T) {
	f := newLoginCodeFixture(t)
	req := f.issue(t)
	f.age(t, req.ChallengeID, 6*time.Minute)
	expired := f.prompt(t, req, "expired")
	require.Zero(t, expired.ExpiresIn)
	require.Zero(t, expired.ResendAfter)
	f.checkLogins(t, 0)
}

func TestLoginCodeStaleResendKeepsLatestLetter(t *testing.T) {
	f := newLoginCodeFixture(t)
	old := f.issue(t)
	f.age(t, old.ChallengeID, 6*time.Minute)
	newer := f.prompt(t, f.start, "sent")
	current := f.start
	current.ChallengeID, current.Code = newer.ChallengeID, f.mail.code
	f.age(t, newer.ChallengeID, 61*time.Second)
	old.Code, old.ResendCode = "", true
	f.rejected(t, old, f.meta)
	require.Equal(t, 2, f.mail.calls)
	f.signedIn(t, current)
}

func TestLoginCodeSendBudgetIsSeparateFromPasswordLock(t *testing.T) {
	f := newLoginCodeFixture(t)
	current := f.issue(t)
	other := f.meta
	other.BrowserKey = services.NewBrowserKey()
	out, err := f.auth.Login(t.Context(), f.start, &other)
	var domain *apperr.Error
	require.ErrorAs(t, err, &domain)
	require.Nil(t, out)
	require.Equal(t, 429, domain.Code)
	require.Equal(t, "send", domain.Headers["X-Login-Code-Limit"])
	require.NotEmpty(t, domain.Headers["Retry-After"])
	require.Equal(t, 1, f.mail.calls)
	f.signedIn(t, current)
}

func TestLoginCodePersonalProfileAndLogoutAll(t *testing.T) {
	f := newLoginCodeFixture(t)
	req := f.issue(t)
	f.signedIn(t, req)
	f.age(t, req.ChallengeID, 61*time.Second)
	_, err := f.auth.LogoutAll(t.Context(), f.start.Username)
	require.NoError(t, err)
	require.NoError(t, f.db.Model(&models.UserDevice{}).Where("user_id = ?", f.userID).Update("is_personal", true).Error)
	p := f.prompt(t, f.start, "sent")
	req.ChallengeID, req.Code = p.ChallengeID, f.mail.code
	f.signedIn(t, req)
	var d models.UserDevice
	require.NoError(t, f.db.Where("user_id = ?", f.userID).Take(&d).Error)
	policy, err := services.ReadSessionPolicy(t.Context(), f.db)
	require.NoError(t, err)
	require.NotNil(t, d.LoginCodeValidUntil)
	require.NotNil(t, d.LoginCodeVerifiedAt)
	require.Equal(t, time.Duration(policy.SessionHours)*time.Hour, d.LoginCodeValidUntil.Sub(*d.LoginCodeVerifiedAt))
}

func TestLoginCodeDifferentOwnerClearsPriorConfirmation(t *testing.T) {
	f := newLoginCodeFixture(t)
	req := f.issue(t)
	f.signedIn(t, req)
	f.age(t, req.ChallengeID, 61*time.Second)
	other := models.User{Username: "test_login_code_shift", Password: services.HashPassword(req.Password), TypeID: 1, IsActive: true}
	require.NoError(t, f.db.Create(&other).Error)
	// A second service simulates a change of owner without a mail challenge.
	// Binding the profile alone must clear the previous user's confirmation.
	service := services.NewAuthService(f.db, testutil.TestJWTSecret, testutil.TestJWTRefreshSecret, 15*time.Minute, 168*time.Hour)
	_, err := service.Login(t.Context(), models.LoginRequest{Username: other.Username, Password: req.Password}, &f.meta)
	require.NoError(t, err)
	f.prompt(t, f.start, "sent")
	f.rejected(t, req, f.meta)
	f.checkLogins(t, 1)
}

func TestLoginCodeResendReplacesAttempt(t *testing.T) {
	f := newLoginCodeFixture(t)
	old := f.issue(t)
	resend := f.start
	resend.ChallengeID, resend.ResendCode = old.ChallengeID, true
	wait := f.prompt(t, resend, "cooldown")
	require.Positive(t, wait.ResendAfter)
	require.Equal(t, 1, f.mail.calls)
	f.age(t, old.ChallengeID, 61*time.Second)
	next := f.prompt(t, resend, "sent")
	require.Equal(t, 2, f.mail.calls)
	require.NotEqual(t, old.ChallengeID, next.ChallengeID)
	req := f.start
	req.ChallengeID, req.Code = next.ChallengeID, f.mail.code
	f.rejected(t, old, f.meta)
	f.checkLogins(t, 0)
	f.signedIn(t, req)
	f.checkLogins(t, 1)
}

func TestLoginCodeMailFailureDoesNotSignIn(t *testing.T) {
	for _, step := range []string{"initial", "resend"} {
		t.Run(step, func(t *testing.T) {
			f := newLoginCodeFixture(t)
			req := f.start
			if step == "resend" {
				req.ChallengeID = f.issue(t).ChallengeID
				req.ResendCode = true
				f.age(t, req.ChallengeID, 61*time.Second)
			}
			calls := f.mail.calls
			f.mail.err = errors.New("synthetic delivery failure")
			out, err := f.auth.Login(t.Context(), req, &f.meta)
			require.Equal(t, calls+1, f.mail.calls)
			require.True(t, err != nil && out == nil, "delivery failure must not report a sent code")
			f.checkLogins(t, 0)
		})
	}
}
