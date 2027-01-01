package services

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/labstack/echo/v5"
	"gorm.io/gorm/clause"
	"systemburo/internal/models"
)

// ApplicationSelectionRow соответствует одному видимому вложению, включая
// повтор одного типа внутри заявки. Источник данных — только сервер.
type ApplicationSelectionRow struct {
	ApplicationID     int       `json:"application_id"`
	ApplicationNumber string    `json:"application_number"`
	SentAt            time.Time `json:"sent_at"`
	Organization      string    `json:"organization"`
	OrganizationKey   string    `json:"organization_key"`
	AttachmentID      int       `json:"attachment_id"`
	TypeID            int       `json:"type_id"`
	TypeName          string    `json:"type_name"`
	AttachmentName    string    `json:"attachment_name"`
	WorkName          string    `json:"work_name"`
	Review            bool      `json:"review"`
	ReviewReason      string    `json:"review_reason,omitempty"`
	HasTemplate       bool      `json:"has_template"`
}

const maxSelectionRows = 10000

func (s *applicationService) GetApplicationSelection(ctx context.Context, username string, filter ApplicationFilter) ([]ApplicationSelectionRow, error) {
	if err := s.validateCenterFilter(ctx, filter); err != nil {
		return nil, err
	}
	user, err := s.getUserByUsername(ctx, username)
	if err != nil {
		return nil, err
	}
	approver, err := s.isApprover(ctx, user.ID)
	if err != nil {
		return nil, err
	}
	return s.selectionRows(ctx, user, approver, filter, nil)
}

func (s *applicationService) addCenterMatches(ctx context.Context, user *models.User, approver bool, filter ApplicationFilter, apps []ApplicationWithDetails) error {
	f := filter.Center
	if len(apps) == 0 || len(f.Types) == 0 && f.Work == "" && !f.HasSender() && !f.HasParty() {
		return nil
	}
	byID := make(map[int]*ApplicationWithDetails, len(apps))
	ids := make([]int, 0, len(apps))
	for i := range apps {
		ids = append(ids, apps[i].ID)
		byID[apps[i].ID] = &apps[i]
	}
	selected, err := s.selectionRows(ctx, user, approver, filter, ids)
	if err != nil {
		return err
	}
	for _, row := range selected {
		if app := byID[row.ApplicationID]; app != nil {
			app.MatchingAttachments = append(app.MatchingAttachments, row)
		}
	}
	return nil
}

// Сначала ограничиваем заявки теми же правилами, что в списке. Затем выбираем
// конкретные вложения, повторно применяя видимость при частичной пересылке.
func (s *applicationService) selectionRows(ctx context.Context, user *models.User, approver bool, filter ApplicationFilter, ids []int) ([]ApplicationSelectionRow, error) {
	viewerID := forwardViewerID(user)
	f := filter.Center
	q := s.buildApplicationsBaseQuery(ctx, user.ID, viewerID, approver, filter)
	if len(ids) > 0 {
		q = q.Where("a.id IN ?", ids)
	}
	join, joinArgs := f.workJoin()
	q = q.Joins("JOIN attachments pick ON ?", f.matchesForJoin(viewerID)).
		Joins("LEFT JOIN unique_attachments ua ON ua.id=pick.unique_attachment_id").
		Joins(join, joinArgs...)
	// В списке похожие номера отделены от обычных совпадений. При выгрузке
	// их также требуется проверить и включить вручную.
	regular := clause.Expr{SQL: "TRUE"}
	if filter.SearchQuery != nil {
		if near, _ := nearPlateCondition("cp.car_number", *filter.SearchQuery); near != "FALSE" {
			regular.SQL, regular.Vars = centerSearchCondition(*filter.SearchQuery, true, viewerID)
		}
	}
	reason := "CASE WHEN NOT COALESCE((?), FALSE) THEN 'Похожий номер автомобиля' WHEN (? IS NULL) THEN 'Тип организации или отправителя не указан' WHEN NOT (?) THEN 'Похожая формулировка' ELSE '' END"
	if f.Work != "" {
		q = q.Where("work.name IS NOT NULL AND ?", f.workMatch(true))
	}
	// Если подходит только компания, для группировки и названия берём её.
	company := clause.Expr{SQL: "FALSE"}
	if f.HasParty() {
		company = clause.Expr{SQL: "(c.type IN ? AND (o.type IN ?) IS NOT TRUE)", Vars: []any{f.PartyTypes, f.PartyTypes}}
	}
	fields := `a.id AS application_id, a.application_number, a.sending_datetime AS sent_at,
    CASE WHEN ? THEN c.name ELSE COALESCE(o.name,c.name,'Не указана') END AS organization,
    CASE WHEN o.id IS NULL OR ? THEN 'c-'||c.id ELSE 'o-'||o.id END AS organization_key,
    pick.id AS attachment_id,
    COALESCE(pick.unique_attachment_id,0) AS type_id,
    COALESCE(NULLIF(ua.display_name,''),NULLIF(ua.name,''),NULLIF(pick.attachment_name,''),'Без типа') AS type_name,
    COALESCE(NULLIF(pick.attachment_display_name,''),NULLIF(pick.attachment_name,''),ua.display_name,ua.name,'') AS attachment_name,
    COALESCE(work.name,'') AS work_name,
    EXISTS (SELECT 1 FROM attachment_templates tpl WHERE tpl.unique_attachment_id=pick.unique_attachment_id AND tpl.is_active) AS has_template, ` + reason + " AS review_reason"
	rows := make([]ApplicationSelectionRow, 0)
	err := q.Select(fields, company, company, regular, f.tenantMatch(), f.workMatch(false)).
		Order("a.sending_datetime DESC, a.id DESC, pick.id ASC").Limit(maxSelectionRows + 1).Scan(&rows).Error
	if err != nil {
		slog.Error("Ошибка выборки вложений Центра", "error", err)
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Не удалось получить вложения")
	}
	if len(rows) > maxSelectionRows {
		return nil, echo.NewHTTPError(http.StatusUnprocessableEntity, "Найдено больше 10 000 вложений. Уточните условия поиска")
	}
	for i := range rows {
		rows[i].Review = rows[i].ReviewReason != ""
	}
	return rows, nil
}

func (f CenterFilter) matchesForJoin(viewerID int) clause.Expr {
	// В JOIN нет ссылки на work, поскольку значение поля читается следующим JOIN.
	f.Work = ""
	return f.matches(viewerID)
}
