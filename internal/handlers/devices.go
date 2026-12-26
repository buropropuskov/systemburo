package handlers

import (
	"systemburo/internal/apperr"
	"systemburo/internal/services"

	"github.com/labstack/echo/v5"
)

type DeviceHandler struct{ service *services.DeviceService }

func NewDeviceHandler(s *services.DeviceService) *DeviceHandler { return &DeviceHandler{service: s} }

func (h *DeviceHandler) List(c *echo.Context) error {
	userID, family, err := currentDeviceIdentity(c)
	if err != nil {
		return err
	}
	devices, err := h.service.List(c.Request().Context(), userID, family, browserDeviceKey(c))
	if err != nil {
		return err
	}
	return RespondSuccess(c, map[string]any{"devices": devices})
}

func (h *DeviceHandler) Update(c *echo.Context) error {
	userID, family, err := currentDeviceIdentity(c)
	if err != nil {
		return err
	}
	var body struct {
		Personal *bool `json:"is_personal" validate:"required"`
		Details  *bool `json:"show_details_after_logout" validate:"required"`
	}
	if err := BindAndValidate(c, &body); err != nil || body.Personal == nil || body.Details == nil {
		return apperr.Validation("Укажите режим устройства и настройки уведомлений")
	}
	if err := h.service.Update(c.Request().Context(), userID, family, browserDeviceKey(c), *body.Personal, *body.Details); err != nil {
		return err
	}
	return RespondMessage(c, "Настройки устройства сохранены")
}

func (h *DeviceHandler) Action(c *echo.Context) error {
	userID, family, err := currentDeviceIdentity(c)
	if err != nil {
		return err
	}
	id, err := ParseID(c, "id")
	if err != nil {
		return apperr.Validation("Некорректный номер устройства")
	}
	action := c.Param("action")
	var body struct {
		Label string `json:"label" validate:"required,max=64"`
	}
	if action == "rename" {
		if err := BindAndValidate(c, &body); err != nil {
			return apperr.Validation("Введите название устройства до 64 символов")
		}
	}
	if err := h.service.Action(c.Request().Context(), userID, family, id, action, body.Label); err != nil {
		return err
	}
	return RespondMessage(c, "Изменения сохранены")
}

func (h *DeviceHandler) AdminList(c *echo.Context) error {
	actorID, family, err := currentDeviceIdentity(c)
	if err != nil {
		return err
	}
	targetID, err := ParseID(c, "userId")
	if err != nil {
		return apperr.Validation("Некорректный номер пользователя")
	}
	devices, err := h.service.AdminList(c.Request().Context(), actorID, targetID, family)
	if err != nil {
		return err
	}
	return RespondSuccess(c, map[string]any{"devices": devices})
}

func (h *DeviceHandler) AdminRevoke(c *echo.Context) error {
	actorID, family, err := currentDeviceIdentity(c)
	if err != nil {
		return err
	}
	targetID, err := ParseID(c, "userId")
	if err != nil {
		return apperr.Validation("Некорректный номер пользователя")
	}
	id, err := ParseID(c, "id")
	if err != nil {
		return apperr.Validation("Некорректный номер устройства")
	}
	if err := h.service.AdminRevoke(c.Request().Context(), actorID, targetID, family, id); err != nil {
		return err
	}
	return RespondMessage(c, "Доступ устройства отозван")
}
