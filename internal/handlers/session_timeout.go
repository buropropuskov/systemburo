package handlers

import (
	"github.com/labstack/echo/v5"
	"systemburo/internal/services"
)

func SessionTimeout(clock *services.SessionClock, action services.SessionAction) echo.HandlerFunc {
	return func(c *echo.Context) error {
		state, err := clock.Apply(c.Request().Context(), action)
		if err != nil {
			return err
		}
		return RespondSuccess(c, state)
	}
}
