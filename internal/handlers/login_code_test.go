package handlers_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
	"systemburo/internal/handlers"
	"systemburo/internal/models"
	"systemburo/internal/services"
)

type loginCodeOnly struct{ services.AuthService }

func (loginCodeOnly) Login(context.Context, models.LoginRequest, *services.RequestMeta) (*models.LoginResponse, error) {
	// Even a mistakenly populated service response must not expose credentials.
	return &models.LoginResponse{
		Token: "fixture", RefreshToken: "fixture", IsSuperAdmin: true, Organization: "fixture",
		LoginCode: &models.LoginCodePrompt{State: "expired", ChallengeID: "test", MaskedEmail: "•••@example.invalid"},
	}, nil
}

func TestLoginCodePromptIsNotASession(t *testing.T) {
	e := echo.New()
	h := handlers.NewAuthHandler(loginCodeOnly{}, nil, false, time.Hour)
	req := httptest.NewRequest(http.MethodPost, "/login", strings.NewReader(`{"username":"fixture","password":"fixture"}`))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	require.NoError(t, h.Login(e.NewContext(req, rec)))
	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, "no-store", rec.Header().Get("Cache-Control"))
	var body struct {
		Success bool
		Data    map[string]json.RawMessage
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.True(t, body.Success)
	require.Len(t, body.Data, 1)
	require.JSONEq(t, `{"state":"expired","challenge_id":"test","masked_email":"•••@example.invalid","expires_in":0,"resend_after":0}`, string(body.Data["login_code"]))
	cookies := rec.Result().Cookies()
	require.Len(t, cookies, 1)
	require.Equal(t, "__Host-sb-browser", cookies[0].Name)
	require.True(t, cookies[0].Secure && cookies[0].HttpOnly && cookies[0].SameSite == http.SameSiteStrictMode)
}
