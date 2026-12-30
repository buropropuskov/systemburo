package handlers

import (
	"net/http"
	"net/url"

	"systemburo/internal/apperr"
	"systemburo/internal/download"

	"github.com/labstack/echo/v5"
)

// GetCenterAttachmentTypes возвращает типы для одной вкладки независимо от фильтров списка.
func (h *ApplicationHandler) GetCenterAttachmentTypes(c *echo.Context) error {
	download.NoStore(c)
	username := GetUsername(c)
	if username == "" || GetUserID(c) <= 0 {
		return apperr.Unauthorized("Необходима авторизация")
	}

	query, err := url.ParseQuery(c.Request().URL.RawQuery)
	archive := query["archive"]
	if err != nil || len(query) != 1 || len(archive) != 1 || (archive[0] != "true" && archive[0] != "false") {
		return echo.NewHTTPError(http.StatusBadRequest, "Укажите только вкладку Центра заявок")
	}
	// Общая со списком проверка права center.archive и регистрация отказа в доступе.
	filter, err := h.bindApplicationListFilter(c)
	if err != nil {
		return err
	}
	types, err := h.service.GetCenterAttachmentTypes(c.Request().Context(), username, *filter.Archive)
	if err != nil {
		return err
	}
	return RespondSuccess(c, types)
}
