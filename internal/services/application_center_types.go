package services

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/labstack/echo/v5"
)

// CenterAttachmentType содержит только поля справочника для фильтра Центра.
type CenterAttachmentType struct {
	ID          int     `json:"id"`
	DisplayName *string `json:"display_name"`
	Name        *string `json:"name"`
	Title       *string `json:"title"`
	IsActive    bool    `json:"is_active"`
}

func (s *applicationService) GetCenterAttachmentTypes(ctx context.Context, username string, archive bool) ([]CenterAttachmentType, error) {
	user, err := s.getUserByUsername(ctx, username)
	if err != nil {
		return nil, err
	}
	approver, err := s.isApprover(ctx, user.ID)
	if err != nil {
		return nil, err
	}

	// Видимость заявки и конкретного вложения при частичной пересылке проверяем отдельно.
	viewerID := forwardViewerID(user)
	filter := ApplicationFilter{Archive: &archive}
	visibleDisabled := s.buildApplicationsBaseQuery(ctx, user.ID, viewerID, approver, filter).
		Joins("JOIN attachments pick ON ?", filter.Center.matchesForJoin(viewerID)).
		Joins("JOIN unique_attachments disabled ON disabled.id = pick.unique_attachment_id AND NOT disabled.is_active").
		Distinct("pick.unique_attachment_id")

	types := make([]CenterAttachmentType, 0)
	err = s.db.WithContext(ctx).Table("unique_attachments ua").
		Select("ua.id, ua.display_name, ua.name, ua.title, ua.is_active").
		Where("ua.is_active OR ua.id IN (?)", visibleDisabled).
		Order("ua.title, ua.display_name, ua.id").
		Scan(&types).Error
	if err != nil {
		slog.Error("Ошибка получения типов вложений Центра", "error", err)
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Не удалось получить типы вложений")
	}
	return types, nil
}
