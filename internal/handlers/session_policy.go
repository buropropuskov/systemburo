package handlers

import (
	"systemburo/internal/apperr"
	"systemburo/internal/services"

	"github.com/labstack/echo/v5"
	"gorm.io/gorm"
)

type SessionPolicyHandler struct {
	db *gorm.DB
}

func NewSessionPolicyHandler(db *gorm.DB) *SessionPolicyHandler {
	return &SessionPolicyHandler{db: db}
}

func (h *SessionPolicyHandler) Get(c *echo.Context) error {
	p, err := services.ReadSessionPolicy(c.Request().Context(), h.db)
	if err != nil {
		return apperr.Internal("Не удалось прочитать настройки сеанса", err)
	}
	return RespondSuccess(c, p)
}

func (h *SessionPolicyHandler) Update(c *echo.Context) error {
	p, err := services.DecodeSessionPolicy(c.Request().Body)
	if err != nil {
		return apperr.Validation(err.Error())
	}
	if err := services.SaveSessionPolicy(c.Request().Context(), h.db, p); err != nil {
		return apperr.Internal("Не удалось сохранить настройки сеанса", err)
	}
	return RespondSuccess(c, p)
}
