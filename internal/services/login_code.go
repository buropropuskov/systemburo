package services

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math/big"
	"net/http"
	"net/mail"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"systemburo/internal/apperr"
	"systemburo/internal/models"
)

const (
	loginCodeTemplate = "login_code"
	loginCodeTTL      = 5 * time.Minute
	loginCodeInterval = time.Minute
	loginCodeAttempts = 5
	loginCodesPerHour = 10
)

// WithLoginCodes is opt-in. A missing mail transport must never fall back to
// a password-only login when the installation requires the second step.
func WithLoginCodes(sender MailSender) AuthServiceOption {
	return func(s *authService) {
		s.requireLoginCode = true
		s.loginCodeMail = sender
	}
}

type loginCodeStep struct {
	prompt          *models.LoginCodePrompt
	verified        bool
	message         *MailMessage
	expires, resend time.Time
}

func validLoginCodeRequest(r models.LoginRequest, enabled bool) bool {
	if r.ChallengeID == "" {
		return r.Code == "" && !r.ResendCode
	}
	id, err := uuid.Parse(r.ChallengeID)
	if !enabled || err != nil || id.Version() != 4 || id.String() != r.ChallengeID {
		return false
	}
	if r.ResendCode {
		return r.Code == ""
	}
	return len(r.Code) == 6 && strings.Trim(r.Code, "0123456789") == ""
}

func (s *authService) loginCodeHash(row *models.LoginCodeChallenge, address, code string) string {
	mac := hmac.New(sha256.New, s.jwtRefreshSecret)
	fmt.Fprintf(mac, "systemburo/login-code/v1\x00%d\x00%s\x00%s\x00%s\x00%s",
		row.UserID, row.ID, row.BrowserHash, address, code)
	return hex.EncodeToString(mac.Sum(nil))
}

func loginCodeMailUnavailable() error {
	return apperr.New(http.StatusServiceUnavailable,
		"Не удалось отправить код. Повторите вход через минуту. Если письмо не приходит, обратитесь к администратору.")
}

func loginCodeStale() error {
	return apperr.Validation("Подтверждение уже недоступно. Начните вход заново.")
}

func loginPrompt(row *models.LoginCodeChallenge, address, state string) loginCodeStep {
	local, host, _ := strings.Cut(address, "@")
	masked := "•••@" + host
	if chars := []rune(local); len(chars) > 1 {
		masked = string(chars[0]) + masked
	}
	return loginCodeStep{
		prompt:  &models.LoginCodePrompt{ChallengeID: row.ID, MaskedEmail: masked, State: state},
		expires: row.ExpiresAt, resend: row.CreatedAt.Add(loginCodeInterval),
	}
}

// The user row is locked and the password has been rechecked. Serialize two
// accounts using the same profile, in the same lock order as BindDeviceLogin.
func (s *authService) checkLoginCode(ctx context.Context, tx *gorm.DB, user *models.User, meta *RequestMeta, req models.LoginRequest) (loginCodeStep, error) {
	if meta == nil || meta.BrowserKey == "" || len(s.jwtRefreshSecret) == 0 {
		return loginCodeStep{}, loginCodeStale()
	}
	address := ""
	if user.Email != nil {
		address = normalizeUserEmail(*user.Email)
	}
	if parsed, err := mail.ParseAddress(address); err != nil || parsed.Address != address {
		return loginCodeStep{}, apperr.Forbidden("Для входа нужен адрес электронной почты. Обратитесь к администратору.")
	}
	hash := BrowserKeyHash(meta.BrowserKey)
	var browser models.BrowserDevice
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("key_hash = ?", hash).Limit(1).Find(&browser).Error; err != nil {
		return loginCodeStep{}, err
	}
	now := time.Now().UTC()
	if req.ChallengeID == "" {
		if browser.ID != 0 && !user.IsBanned {
			allowed, err := loginCodeRemembered(ctx, tx, user.ID, hash, now)
			if err != nil || allowed {
				return loginCodeStep{}, err
			}
		}
		return s.issueLoginCode(tx, user.ID, hash, address, now)
	}
	// A continuation is always validated, even if a different tab has
	// meanwhile signed in and marked this profile as remembered.
	var row models.LoginCodeChallenge
	result := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("id = ? AND user_id = ? AND browser_hash = ? AND used_at IS NULL", req.ChallengeID, user.ID, hash).
		Limit(1).Find(&row)
	if result.Error != nil {
		return loginCodeStep{}, result.Error
	}
	if result.RowsAffected != 1 {
		return loginCodeStep{}, loginCodeStale()
	}
	now = time.Now().UTC()
	if req.ResendCode {
		return s.issueLoginCode(tx, user.ID, hash, address, now)
	}
	if !now.Before(row.ExpiresAt) {
		return loginPrompt(&row, address, "expired"), nil
	}
	if row.Attempts >= loginCodeAttempts {
		return loginPrompt(&row, address, "locked"), nil
	}
	if !hmac.Equal([]byte(row.CodeHash), []byte(s.loginCodeHash(&row, address, req.Code))) {
		row.Attempts++
		if err := tx.Model(&row).Update("attempts", row.Attempts).Error; err != nil {
			return loginCodeStep{}, err
		}
		state := "invalid"
		if row.Attempts == loginCodeAttempts {
			state = "locked"
		}
		return loginPrompt(&row, address, state), nil
	}
	used := tx.Model(&row).Where("used_at IS NULL").Update("used_at", now)
	if used.Error != nil {
		return loginCodeStep{}, used.Error
	}
	if used.RowsAffected != 1 {
		return loginCodeStep{}, loginCodeStale()
	}
	return loginCodeStep{verified: true}, nil
}

func (s *authService) issueLoginCode(tx *gorm.DB, userID int, hash, address string, now time.Time) (loginCodeStep, error) {
	if s.loginCodeMail == nil || !s.loginCodeMail.Enabled() {
		return loginCodeStep{}, loginCodeMailUnavailable()
	}
	// Both a new form submission and a resend share the same user budget.
	var recent []models.LoginCodeChallenge
	if err := tx.Where("user_id = ? AND created_at > ?", userID, now.Add(-time.Hour)).
		Order("created_at DESC").Limit(loginCodesPerHour).Find(&recent).Error; err != nil {
		return loginCodeStep{}, err
	}
	if len(recent) > 0 && now.Before(recent[0].CreatedAt.Add(loginCodeInterval)) {
		last := &recent[0]
		if last.BrowserHash == hash && last.UsedAt == nil {
			state := "cooldown"
			if last.Attempts >= loginCodeAttempts {
				state = "locked"
			}
			return loginPrompt(last, address, state), nil
		}
		return loginCodeStep{}, loginCodeLimit(last.CreatedAt.Add(loginCodeInterval), now)
	}
	if len(recent) >= loginCodesPerHour {
		return loginCodeStep{}, loginCodeLimit(recent[len(recent)-1].CreatedAt.Add(time.Hour), now)
	}
	if err := closeLoginCodeChallenges(tx.Where("user_id = ? AND browser_hash = ?", userID, hash), now); err != nil {
		return loginCodeStep{}, err
	}
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return loginCodeStep{}, err
	}
	code := fmt.Sprintf("%06d", n.Int64())
	row := models.LoginCodeChallenge{
		ID: uuid.NewString(), UserID: userID, BrowserHash: hash,
		CreatedAt: now, ExpiresAt: now.Add(loginCodeTTL),
	}
	row.CodeHash = s.loginCodeHash(&row, address, code)
	if err := tx.Create(&row).Error; err != nil {
		return loginCodeStep{}, err
	}
	step := loginPrompt(&row, address, "sent")
	step.message = &MailMessage{
		TemplateCode: loginCodeTemplate, To: address, Subject: "Код для входа в Бюро пропусков",
		Body: "Код для входа: " + code + "\n\nКод действует 5 минут. Никому его не сообщайте. Если вы не входили в систему, обратитесь к администратору.",
	}
	return step, nil
}

func loginCodeLimit(until, now time.Time) error {
	return apperr.TooManyRequests("Слишком много запросов кода. Повторите вход позже.").
		WithHeader("X-Login-Code-Limit", "send").
		WithHeader("Retry-After", fmt.Sprint(loginCodeSeconds(until, now)))
}

func loginCodeSeconds(until, now time.Time) int {
	return max(0, int((until.Sub(now)+time.Second-1)/time.Second))
}

func (s *authService) finishLoginCode(ctx context.Context, step loginCodeStep, user *models.User, meta *RequestMeta) (*models.LoginResponse, error) {
	if step.message != nil {
		sendCtx, cancel := context.WithTimeout(ctx, 7*time.Second)
		defer cancel()
		if err := s.loginCodeMail.SendNow(sendCtx, *step.message); err != nil {
			// A rejected or ambiguous delivery cannot grant access. Keep the
			// attempt in the hourly budget, without persisting the message.
			cleanup, stop := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
			defer stop()
			expire := s.db.WithContext(cleanup).Model(&models.LoginCodeChallenge{}).
				Where("id = ? AND used_at IS NULL", step.prompt.ChallengeID).Update("used_at", time.Now().UTC())
			s.recordAuthEvent(cleanup, &user.ID, user.Username, models.AuthEventLoginError, false, meta, "Не удалось отправить код входа")
			if expire.Error != nil {
				return nil, sessionUnavailable(expire.Error)
			}
			return nil, loginCodeMailUnavailable()
		}
	} else if step.prompt.State == "invalid" || step.prompt.State == "locked" {
		s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventLoginFailed, false, meta, "Неверный код входа или достигнут лимит попыток")
	}
	now := time.Now().UTC()
	step.prompt.ExpiresIn = loginCodeSeconds(step.expires, now)
	step.prompt.ResendAfter = loginCodeSeconds(step.resend, now)
	return &models.LoginResponse{LoginCode: step.prompt}, nil
}
