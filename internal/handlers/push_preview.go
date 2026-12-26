package handlers

import (
	"mime"
	"net/http"

	"github.com/labstack/echo/v5"
	"systemburo/internal/services"
)

// Preview deliberately does not resolve or refresh a login. Both the original
// signal and the current device cookie are required, including on a click.
func (h *PushHandler) Preview(c *echo.Context) error {
	c.Response().Header().Set("Cache-Control", "no-store")
	denied := echo.NewHTTPError(http.StatusNotFound, "Уведомление недоступно")
	svc, ok := h.service.(services.PushPreviewer)
	key := browserDeviceKey(c)
	req := c.Request()
	media, _, err := mime.ParseMediaType(req.Header.Get("Content-Type"))
	if !ok || key == "" || err != nil || media != "application/json" {
		return denied
	}
	req.Body = http.MaxBytesReader(nil, req.Body, 1024)
	var input struct {
		Signal string `json:"signal" validate:"required,max=512"`
	}
	if err := BindAndValidate(c, &input); err != nil {
		return denied
	}
	out, err := svc.Preview(req.Context(), key, input.Signal)
	if err != nil {
		return denied
	}
	return RespondSuccess(c, out)
}
