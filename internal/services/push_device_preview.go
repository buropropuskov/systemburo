package services

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"gorm.io/gorm"
	"systemburo/internal/models"
)

// Both the sender and the browser preview use this query. A live session is
// tied to this exact device and owner. Personal trust can outlast the session,
// but cannot authorize any other operation or change the session clocks.
type pushRecipient struct {
	models.PushSubscription
	KeyHash                string
	Live                   bool
	Trusted                bool
	ShowDetailsAfterLogout bool
}

func (s *pushService) pushRecipients(ctx context.Context, now time.Time) *gorm.DB {
	live := liveSessionTokens(s.db.WithContext(ctx).Model(&models.RefreshToken{}), now).
		Select("1").
		Where("refresh_tokens.user_id = push_subscriptions.user_id AND refresh_tokens.family_id = push_subscriptions.family_id").
		Where("clock.device_id = push_subscriptions.device_id AND NOT refresh_tokens.is_revoked AND refresh_tokens.expires_at > ?", now)
	return s.db.WithContext(ctx).Model(&models.PushSubscription{}).
		Select(`push_subscriptions.*, browser.key_hash, device.show_details_after_logout,
			EXISTS (?) AS live, (device.is_personal AND device.trusted_until IS NOT NULL AND device.trusted_until > ?) AS trusted`, live, now).
		Joins("JOIN browser_devices browser ON browser.id = push_subscriptions.device_id AND browser.binding_version = push_subscriptions.binding_version").
		Joins("JOIN user_devices device ON device.device_id = browser.id AND device.user_id = push_subscriptions.user_id").
		Joins("JOIN users owner ON owner.id = push_subscriptions.user_id").
		Where("owner.is_active AND NOT owner.is_banned AND (owner.locked_until IS NULL OR owner.locked_until <= ?)", now).
		Where("device.push_enabled AND device.revoked_at IS NULL AND NOT push_subscriptions.paused").
		Where("browser.key_hash <> '' AND browser.binding_version <> '' AND push_subscriptions.family_id <> ''")
}

type pushSignalClaims struct {
	Subscription int
	User         int
	Version      string
	Notification int
	Expires      int64
}

var errInvalidPushSignal = errors.New("уведомление недоступно")

// Use a purpose-separated key across instances. GCM generates a fresh nonce
// for every delivery. The browser cookie hash is authenticated, never sent.
func (s *pushService) signalCipher() (cipher.AEAD, error) {
	if !s.Configured() {
		return nil, errInvalidPushSignal
	}
	key, err := hkdf.Key(sha256.New, []byte(s.privateKey), nil, "systemburo/push-preview/v1", 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (s *pushService) pushSignal(sub pushRecipient, notificationID int, now time.Time) ([]byte, error) {
	aead, err := s.signalCipher()
	if err != nil {
		return nil, err
	}
	claims := pushSignalClaims{
		Subscription: sub.ID, User: sub.UserID, Version: sub.BindingVersion, Notification: notificationID,
		Expires: now.Unix() + pushMessageTTLSeconds,
	}
	data, err := json.Marshal(claims)
	if err != nil {
		return nil, err
	}
	sealed := aead.Seal(nil, nil, data, []byte(sub.KeyHash))
	return json.Marshal(map[string]string{"signal": base64.RawURLEncoding.EncodeToString(sealed)})
}

func (s *pushService) openPushSignal(signal, keyHash string, now time.Time) (pushSignalClaims, error) {
	var claim pushSignalClaims
	if signal == "" || len(signal) > 512 || keyHash == "" {
		return claim, errInvalidPushSignal
	}
	sealed, err := base64.RawURLEncoding.Strict().DecodeString(signal)
	if err != nil {
		return claim, errInvalidPushSignal
	}
	aead, err := s.signalCipher()
	if err != nil {
		return claim, err
	}
	data, err := aead.Open(nil, nil, sealed, []byte(keyHash))
	if err != nil || json.Unmarshal(data, &claim) != nil || claim.User < 1 || claim.Subscription < 1 ||
		claim.Version == "" || claim.Notification < 0 || claim.Expires <= now.Unix() || claim.Expires > now.Unix()+pushMessageTTLSeconds {
		return pushSignalClaims{}, errInvalidPushSignal
	}
	return claim, nil
}

type PushPreview struct {
	Title string `json:"title"`
	Body  string `json:"body"`
	URL   string `json:"url"`
	Tag   string `json:"tag"`
	Type  string `json:"type"`
}

type PushPreviewer interface {
	Preview(context.Context, string, string) (PushPreview, error)
}

// Preview grants access to one currently visible event, not to the inbox.
// An unverified direct Send has no projection and always stays neutral.
func (s *pushService) Preview(ctx context.Context, rawKey, signal string) (PushPreview, error) {
	if rawKey == "" {
		return PushPreview{}, errInvalidPushSignal
	}
	keyHash := BrowserKeyHash(rawKey)
	claim, err := s.openPushSignal(signal, keyHash, time.Now().UTC())
	if err != nil {
		return PushPreview{}, err
	}
	payload := genericPushPayload(0)
	if claim.Notification > 0 {
		var ok bool
		payload, ok, err = s.storedNotificationPreview(ctx, claim.User, claim.Notification)
		if err != nil || !ok {
			return PushPreview{}, errInvalidPushSignal
		}
	}
	// Recheck after projection, close to the response, even on a repeated click.
	var sub pushRecipient
	now := time.Now().UTC()
	err = s.pushRecipients(ctx, now).
		Where("push_subscriptions.id = ? AND push_subscriptions.user_id = ? AND browser.key_hash = ? AND browser.binding_version = ?",
			claim.Subscription, claim.User, keyHash, claim.Version).Take(&sub).Error
	if err != nil || (!sub.Live && !sub.Trusted) || claim.Expires <= time.Now().Unix() {
		return PushPreview{}, errInvalidPushSignal
	}
	return renderPushPreview(payload, sub), nil
}

func renderPushPreview(payload PushPayload, sub pushRecipient) PushPreview {
	body, url := payload.Message, payload.URL
	if !sub.Live {
		url = "/"
		body = ""
		if sub.ShowDetailsAfterLogout {
			body = payload.backgroundBody
		}
	} else if payload.ApplicationID != nil {
		url = "/?open_application=" + strconv.Itoa(*payload.ApplicationID)
	}
	tag := ""
	if payload.NotificationID > 0 {
		digest := sha256.Sum256([]byte(fmt.Sprintf("%s:%d", sub.BindingVersion, payload.NotificationID)))
		tag = base64.RawURLEncoding.EncodeToString(digest[:16])
	}
	return PushPreview{Title: truncatePushText(payload.Title, pushPayloadMaxTitleLen),
		Body: truncatePushText(body, pushPayloadMaxMessageLen), URL: url, Tag: tag, Type: payload.Type}
}
