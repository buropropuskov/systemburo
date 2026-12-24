package handlers

import (
	"log/slog"
	"net/http"

	"systemburo/internal/models"
	"systemburo/internal/services"

	"github.com/labstack/echo/v5"
)

// GetGate отдаёт состояние согласия для текущего пользователя (#1567): нужно ли его
// спрашивать, какой редакции и какой текст показать.
//
// Required уже учитывает и настройку, и исключение супер-администратора: у гейта
// должен быть один источник правды, иначе фронт и сервер разойдутся в том, кого
// закрывать. Супер-администратор -- аварийная дверь: если запрос согласия включён с
// битой настройкой, систему всё равно можно чинить через интерфейс.
func (h *ConsentHandler) GetGate(c *echo.Context) error {
	ctx := c.Request().Context()
	req, err := h.gate.CurrentRequirement(ctx)
	if err != nil {
		return err
	}

	state := models.PDConsentGateState{Version: req.Version, Hash: req.Hash, VersionAt: req.VersionAt, Text: req.Text}
	state.Policy, state.PublicationID = req.Policy, req.PublicationID
	// Документ - скачиваемая копия рядом с текстом, и провалить из-за неё весь ответ
	// нельзя: без ответа пользователь не увидит окна и не сможет согласиться вовсе.
	// Поэтому ошибку логируем, но состояние отдаём.
	doc, docErr := h.settings.GetDataProcessingDoc(ctx)
	if docErr != nil {
		slog.Warn("pd_consent gate: не удалось прочитать документ согласия", "error", docErr)
	} else if req.Policy == nil {
		state.Document = doc
	}

	if IsSuperAdmin(c) || !req.Enabled {
		return RespondSuccess(c, state)
	}
	userID, err := h.resolveUserID(c)
	if err != nil {
		return err
	}
	if req.Policy != nil {
		state.PolicyAcknowledged, err = services.PolicyAcknowledged(h.db.WithContext(ctx), userID, req.Policy.ID)
		if err != nil {
			return err
		}
	}
	accepted, err := h.gate.AcceptedVersion(ctx, userID)
	if err != nil {
		return err
	}
	state.Required = accepted < req.Version || (req.Policy != nil && !state.PolicyAcknowledged)
	return RespondSuccess(c, state)
}

// Accept подтверждает редакцию, которую пользователь видел до отправки формы.
func (h *ConsentHandler) Accept(c *echo.Context) error {
	var shown struct {
		models.PDConsentRevision
		Action string `json:"action"`
	}
	if err := BindAndValidate(c, &shown); err != nil {
		return err
	}
	userID, err := h.resolveUserID(c)
	if err != nil {
		return err
	}
	if shown.Action == "acknowledge_policy" {
		if err := services.AcknowledgePolicy(h.db.WithContext(c.Request().Context()), userID, shown.PDConsentRevision); err != nil {
			return err
		}
		h.gate.Invalidate(userID)
		return h.GetGate(c)
	}
	if shown.Action != "" {
		return echo.NewHTTPError(http.StatusBadRequest, "Неизвестное действие с документом")
	}
	req, consent, err := h.service.AcceptProcessing(c.Request().Context(), userID, shown.PDConsentRevision, c.RealIP(), c.Request().UserAgent(), true)
	if err != nil {
		return err
	}
	if consent != nil {
		h.gate.Invalidate(userID)
	}
	if req.Policy != nil {
		return h.GetGate(c)
	}
	return RespondSuccess(c, models.PDConsentGateState{Version: req.Version, Hash: req.Hash, VersionAt: req.VersionAt, Text: req.Text})
}
