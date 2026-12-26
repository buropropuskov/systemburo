package handlers

import (
	"encoding/base64"
	"net/http"
	"time"

	"github.com/labstack/echo/v5"
	"systemburo/internal/apperr"
	"systemburo/internal/services"
)

const deviceCookieName = "__Host-sb-browser"

func browserDeviceKey(c *echo.Context) string {
	cookie, err := c.Cookie(deviceCookieName)
	if err != nil || len(cookie.Value) != 43 {
		return ""
	}
	b, err := base64.RawURLEncoding.Strict().DecodeString(cookie.Value)
	if err != nil || len(b) != 32 {
		return ""
	}
	return cookie.Value
}

func setBrowserDeviceKey(c *echo.Context, key string) {
	c.SetCookie(&http.Cookie{Name: deviceCookieName, Value: key, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: int(365 * 24 * time.Hour / time.Second)})
}

func currentDeviceIdentity(c *echo.Context) (int, string, error) {
	id, ok := services.SessionIdentityFromContext(c.Request().Context())
	if !ok || id.OwnerUserID <= 0 || id.FamilyID == "" {
		return 0, "", apperr.Unauthorized("Войдите в систему")
	}
	if id.ImpersonatedBy != nil || id.EffectiveUserID != id.OwnerUserID || id.OwnerUserID != GetUserID(c) {
		return 0, "", apperr.Forbidden("Завершите работу от имени другого пользователя.")
	}
	return id.OwnerUserID, id.FamilyID, nil
}

func (h *DeviceHandler) Bind(c *echo.Context) error {
	uid, family, err := currentDeviceIdentity(c)
	if err != nil {
		return err
	}
	key := browserDeviceKey(c)
	fresh := key == ""
	if fresh {
		key = services.NewBrowserKey()
	}
	var refresh string
	if ck, err := c.Cookie(services.RefreshCookieName); err == nil {
		refresh = ck.Value
	}
	ctx := c.Request().Context()
	if err := h.service.EnsureBinding(ctx, uid, family, key, c.Request().UserAgent(), refresh); err != nil {
		return err
	}
	devices, err := h.service.List(ctx, uid, family, key)
	if err != nil {
		return err
	}
	if fresh {
		setBrowserDeviceKey(c, key)
	}
	return RespondSuccess(c, map[string]any{"devices": devices})
}
