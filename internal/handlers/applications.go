package handlers

import (
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"systemburo/internal/models"
	"systemburo/internal/services"

	"github.com/labstack/echo/v5"
)

// ApplicationHandler HTTP-обработчики для работы с заявками.
type ApplicationHandler struct {
	service   services.ApplicationService
	resolver  *services.PermissionResolver
	denialLog *services.AccessDenialService
}

// NewApplicationHandler создаёт экземпляр обработчика заявок.
func NewApplicationHandler(service services.ApplicationService, resolver *services.PermissionResolver, denialLog *services.AccessDenialService) *ApplicationHandler {
	return &ApplicationHandler{service: service, resolver: resolver, denialLog: denialLog}
}

// canOverrideOrganization сообщает, вправе ли вызывающий указать организацию или компанию,
// отличную от своей (#1437): в заявке и в привязке записей реестра машин и сотрудников.
// Резолвер истинен для супер-админа (allowAll), администратора (adminAll, включая
// руководителей: миграция перенесла тип manager на is_admin) и для явного гранта роли,
// группы или личного override; бан и личные deny он учитывает.
func canOverrideOrganization(c *echo.Context, resolver *services.PermissionResolver) (bool, error) {
	set, err := resolver.ResolveFresh(c.Request().Context(), GetUserID(c))
	if err != nil {
		return false, err
	}
	return set.Has(services.KeyApplicationOrganizationOverride), nil
}

// bindApplicationListFilter собирает фильтр списка заявок из query-параметров.
// Одна функция на список и на выгрузку реестра (#1832): набор фильтров у них
// обязан совпадать, а скопированный парсинг разъезжается с первым же новым
// фильтром - в файл уедет не то, что человек видит на экране.
//
// archive и active_today разбираются руками: Bind не кладёт "true"/"false" в
// *bool, а отсутствие параметра должно означать «фильтр не задан», а не false.
func (h *ApplicationHandler) bindApplicationListFilter(c *echo.Context) (services.ApplicationFilter, error) {
	var filter services.ApplicationFilter
	// Список и выгрузка читают один набор параметров. Тело POST содержит только выбор вложений.
	if err := echo.BindQueryParams(c, &filter); err != nil {
		return filter, echo.NewHTTPError(http.StatusBadRequest, "Проверьте параметры списка заявок")
	}
	values, err := url.ParseQuery(c.Request().URL.RawQuery)
	if err != nil {
		return filter, echo.NewHTTPError(http.StatusBadRequest, "Проверьте параметры списка заявок")
	}
	filter.Center, err = services.ParseCenterFilter(values)
	if err != nil {
		return filter, err
	}
	if filter.Center.HasParty() || filter.Center.HasSender() {
		if h.resolver == nil {
			return filter, echo.NewHTTPError(http.StatusServiceUnavailable, "Проверка доступа временно недоступна")
		}
		set, err := h.resolver.ResolveFresh(c.Request().Context(), GetUserID(c))
		if err != nil {
			return filter, err
		}
		if (filter.Center.HasParty() && !set.Has(services.KeyPageAdminDirectories)) ||
			(filter.Center.HasSender() && !set.Has(services.KeyPageAdminUsers)) {
			return filter, echo.NewHTTPError(http.StatusForbidden, "Нет доступа к выбранному условию поиска")
		}
	}
	if filter.SearchQuery != nil {
		query := strings.TrimSpace(*filter.SearchQuery)
		if query == "" {
			filter.SearchQuery = nil
		} else {
			filter.SearchQuery = &query
		}
	}
	if archiveScope := c.QueryParam("archive"); archiveScope != "" {
		archive := archiveScope == "true"
		filter.Archive = &archive
		searchBoth := archiveScope == "all" && (filter.SearchQuery != nil || filter.Center.Work != "")
		if archive || searchBoth {
			if h.resolver == nil {
				return filter, echo.NewHTTPError(http.StatusServiceUnavailable, "Проверка доступа временно недоступна")
			}
			permissions, err := h.resolver.ResolveFresh(c.Request().Context(), GetUserID(c))
			if err != nil {
				return filter, err
			}
			canViewArchive := permissions.Has(services.KeyCenterArchive)
			if archive && !canViewArchive {
				if h.denialLog != nil {
					userID, key := GetUserID(c), services.KeyCenterArchive
					ip, userAgent := c.RealIP(), c.Request().UserAgent()
					h.denialLog.Log(services.LogParams{
						UserID:        &userID,
						Resource:      c.Request().Method + " " + c.Path(),
						PermissionKey: &key,
						Reason:        models.DenialReasonPermission,
						IPAddress:     &ip,
						UserAgent:     &userAgent,
					})
				}
				return filter, echo.NewHTTPError(http.StatusForbidden, "Нет доступа к архиву заявок")
			}
			filter.IncludeArchive = searchBoth && canViewArchive
		}
	}
	if activeTodayStr := c.QueryParam("active_today"); activeTodayStr != "" {
		activeToday := activeTodayStr == "true"
		filter.ActiveToday = &activeToday
	}
	return filter, filter.ValidateDates()
}

// GetApplications godoc
// @Summary      Список заявок для Центра заявок
// @Description  Возвращает заявки с фильтрацией. Принимающие видят все, обычные пользователи -- только свои.
// @Tags         applications
// @Accept       json
// @Produce      json
// @Security     BearerAuth
// @Param        search_query      query string false "Поисковый запрос"
// @Param        organization_id   query int    false "ID организации"
// @Param        company_id        query int    false "ID компании"
// @Param        attachment_type_ids query string false "Типы вложений по ID через запятую"
// @Param        attachment_match query string false "Любой тип (any) или все (all)"
// @Param        tags query string false "Теги Центра через запятую"
// @Param        work_query query string false "Темы работ через запятую"
// @Param        work_mode query string false "Любая тема (any) или все (all)"
// @Param        work_exact query bool false "Точные фразы"
// @Param        party_types query string false "Типы организаций или компаний через запятую"
// @Param        sender_type_ids query string false "ID типов отправителей через запятую, до 100"
// @Param        tenant_party query string false "За кого подано (renter)"
// @Param        sender_kind query string false "Тип отправителя (renter, bureau)"
// @Param        tenant_logic query string false "Условия для организации и отправителя (either, both)"
// @Param        organization_ids  query string false "ID организаций через запятую (мультивыбор)"
// @Param        company_ids       query string false "ID компаний через запятую (мультивыбор)"
// @Param        unload_place_ids  query string false "ID мест разгрузки через запятую (мультивыбор)"
// @Param        passage_table_ids query string false "ID таблиц проходной через запятую (мультивыбор)"
// @Param        confirmation      query string false "Статус согласования"
// @Param        status            query string false "Статус заявки"
// @Param        date_from         query string false "Дата от (YYYY-MM-DD)"
// @Param        date_to           query string false "Дата до (YYYY-MM-DD)"
// @Param        archive           query string false "Режим списка: true, false или all для поиска с правом просмотра архива"
// @Success      200 {array}  services.ApplicationWithDetails
// @Failure      401 {object} models.HTTPError
// @Failure      500 {object} models.HTTPError
// @Router       /applications [get]
func (h *ApplicationHandler) GetApplications(c *echo.Context) error {
	username := c.Get("username").(string)

	filter, err := h.bindApplicationListFilter(c)
	if err != nil {
		return err
	}

	// Legacy mode: if per_page not specified, return all (backward compat)
	if c.QueryParam("per_page") == "" {
		apps, err := h.service.GetApplications(c.Request().Context(), username, filter)
		if err != nil {
			return err
		}
		return RespondSuccess(c, apps)
	}

	var params models.PaginationParams
	if err := c.Bind(&params); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid pagination parameters")
	}
	params.Normalize()
	if _, err := models.CheckedOffset(params.Page, params.PerPage); err != nil {
		return err
	}

	data, total, err := h.service.GetApplicationsPaginated(
		c.Request().Context(), username, filter, params.Page, params.PerPage,
	)
	if err != nil {
		return err
	}
	return RespondPaginated(c, data, models.PaginationMeta{
		Total: total, Page: params.Page, PerPage: params.PerPage,
	})
}

// GetAttachableApplications godoc
// @Summary      Заявки, доступные для привязки ручного вложения
// @Description  Активные согласованные заявки для привязки (#1049 режим-2). Только super/admin
// @Description  (гейт page.admin). В отличие от GET /applications НЕ скоупит по автор/ответственный
// @Description  - админ видит все заявки для привязки.
// @Tags         applications
// @Produce      json
// @Security     BearerAuth
// @Param        search_query query string false "Поисковый запрос"
// @Success      200 {array} services.ApplicationWithDetails
// @Failure      403 {object} models.HTTPError
// @Router       /applications/attachable [get]
func (h *ApplicationHandler) GetAttachableApplications(c *echo.Context) error {
	username := c.Get("username").(string)

	var filter services.ApplicationFilter
	if err := c.Bind(&filter); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid request body")
	}

	if err := filter.ValidateDates(); err != nil {
		return err
	}
	apps, err := h.service.GetAttachableApplications(c.Request().Context(), username, filter)
	if err != nil {
		return err
	}
	return RespondSuccess(c, apps)
}

// GetUserApplications godoc
// @Summary      Заявки текущего пользователя
// @Description  Возвращает заявки текущего пользователя (отправленные им или его организацией)
// @Description  с фильтрацией. Без per_page - полный список (legacy). С per_page - страница
// @Description  через GetUserApplicationsPaginated, meta.total в envelope (#1158).
// @Tags         applications
// @Accept       json
// @Produce      json
// @Security     BearerAuth
// @Param        search_query query string false "Поисковый запрос"
// @Param        confirmation query string false "Статус согласования"
// @Param        status       query string false "Статус заявки"
// @Param        date_from    query string false "Дата от (YYYY-MM-DD)"
// @Param        date_to      query string false "Дата до (YYYY-MM-DD)"
// @Param        page         query int    false "Номер страницы"
// @Param        per_page     query int    false "Размер страницы (включает пагинацию)"
// @Success      200 {array}  services.ApplicationWithDetails
// @Failure      401 {object} models.HTTPError
// @Failure      500 {object} models.HTTPError
// @Router       /applications/user [get]
func (h *ApplicationHandler) GetUserApplications(c *echo.Context) error {
	username := c.Get("username").(string)

	var filter services.ApplicationFilter
	if err := c.Bind(&filter); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid request body")
	}

	if err := filter.ValidateDates(); err != nil {
		return err
	}
	// Legacy mode: per_page не задан - полный список (обратная совместимость).
	if c.QueryParam("per_page") == "" {
		apps, err := h.service.GetUserApplications(c.Request().Context(), username, filter)
		if err != nil {
			return err
		}
		return RespondSuccess(c, apps)
	}

	var params models.PaginationParams
	if err := c.Bind(&params); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid pagination parameters")
	}
	params.Normalize()
	if _, err := models.CheckedOffset(params.Page, params.PerPage); err != nil {
		return err
	}

	data, total, err := h.service.GetUserApplicationsPaginated(
		c.Request().Context(), username, filter, params.Page, params.PerPage,
	)
	if err != nil {
		return err
	}
	return RespondPaginated(c, data, models.PaginationMeta{
		Total: total, Page: params.Page, PerPage: params.PerPage,
	})
}

// GetApplicationByID godoc
// @Summary      Получение заявки по ID
// @Description  Возвращает заявку с обновлением статуса при первом прочтении не отправителем.
// @Tags         applications
// @Produce      json
// @Security     BearerAuth
// @Param        id path int true "ID заявки"
// @Success      200 {object} map[string]interface{}
// @Failure      401 {object} models.HTTPError
// @Failure      403 {object} models.HTTPError
// @Failure      404 {object} models.HTTPError
// @Failure      500 {object} models.HTTPError
// @Router       /applications/{id} [get]
func (h *ApplicationHandler) GetApplicationByID(c *echo.Context) error {
	username := c.Get("username").(string)
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid application ID")
	}

	app, err := h.service.GetApplicationByID(c.Request().Context(), username, id, IsSuperAdmin(c))
	if err != nil {
		return err
	}

	return RespondSuccess(c, app)
}

// GetApplicationDetails godoc
// @Summary      Расширенная информация о заявке
// @Description  Возвращает детальную информацию о заявке с ответственными пользователями.
// @Tags         applications
// @Produce      json
// @Security     BearerAuth
// @Param        id path int true "ID заявки"
// @Success      200 {object} map[string]interface{}
// @Failure      401 {object} models.HTTPError
// @Failure      404 {object} models.HTTPError
// @Failure      500 {object} models.HTTPError
// @Router       /applications/{id}/details [get]
func (h *ApplicationHandler) GetApplicationDetails(c *echo.Context) error {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid application ID")
	}

	username := c.Get("username").(string)
	allowed, accessErr := services.CheckApplicationAccess(c.Request().Context(), h.service, id, username, IsSuperAdmin(c))
	if accessErr != nil {
		return accessErr
	}
	if !allowed {
		return echo.NewHTTPError(http.StatusForbidden, "Access denied")
	}

	// Открытие детали = пользователь увидел текущий статус: гасим его флаг "статус
	// обновился" (#1349). Best-effort - сбой отметки не должен ломать выдачу деталей.
	if err := h.service.MarkStatusSeen(c.Request().Context(), username, id); err != nil {
		slog.Warn("Не удалось отметить просмотр статуса заявки", "application_id", id, "error", err)
	}

	details, err := h.service.GetApplicationDetails(c.Request().Context(), username, id)
	if err != nil {
		return err
	}
	return RespondSuccess(c, details)
}

// SetBureauNote godoc
// @Summary      Заметка бюро по заявке
// @Description  Сохраняет рабочую заметку принимающих по заявке; пустой текст снимает её.
// @Description  Доступно только принимающим, остальным 403. В ответ детали заявки заметка
// @Description  попадает тоже только принимающему.
// @Tags         applications
// @Accept       json
// @Produce      json
// @Security     BearerAuth
// @Param        id      path int                          true "ID заявки"
// @Param        request body services.SetBureauNoteRequest true "Текст заметки"
// @Success      200 {object} services.BureauNoteView
// @Failure      400 {object} models.HTTPError
// @Failure      401 {object} models.HTTPError
// @Failure      403 {object} models.HTTPError
// @Failure      404 {object} models.HTTPError
// @Failure      500 {object} models.HTTPError
// @Router       /applications/{id}/bureau-note [put]
func (h *ApplicationHandler) SetBureauNote(c *echo.Context) error {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid application ID")
	}

	var req services.SetBureauNoteRequest
	if err := BindAndValidate(c, &req); err != nil {
		return err
	}

	// Доступ к заявке отдельно не проверяем: гейт сервиса (роль принимающего) строго
	// уже - принимающий видит все заявки (CanAccessApplication пускает его без условий).
	note, err := h.service.SetBureauNote(c.Request().Context(), c.Get("username").(string), id, req)
	if err != nil {
		return err
	}
	return RespondSuccess(c, note)
}

// CreateApplication godoc
// @Summary      Создание простой заявки
// @Description  Создаёт заявку с автоматическим назначением ответственных из организации/компании.
// @Tags         applications
// @Accept       json
// @Produce      json
// @Security     BearerAuth
// @Param        request body services.ApplicationCreateRequest true "Данные заявки"
// @Success      200 {object} services.ApplicationCreateResponse
// @Failure      400 {object} models.HTTPError
// @Failure      401 {object} models.HTTPError
// @Failure      403 {object} models.HTTPError
// @Failure      500 {object} models.HTTPError
// @Router       /applications [post]
func (h *ApplicationHandler) CreateApplication(c *echo.Context) error {
	username := c.Get("username").(string)

	var req services.ApplicationCreateRequest
	if err := BindAndValidate(c, &req); err != nil {
		return err
	}

	canOverride, err := canOverrideOrganization(c, h.resolver)
	if err != nil {
		return err
	}

	resp, err := h.service.CreateApplication(c.Request().Context(), username, req, canOverride)
	if err != nil {
		return err
	}
	return RespondSuccess(c, resp)
}

// SubmitCompleteApplication godoc
// @Summary      Создание полной заявки с вложениями
// @Description  Создаёт заявку вместе с вложениями (машины, сотрудники, ТМЦ) в одной транзакции.
// @Description  Организация и компания, отличные от указанных в профиле, требуют права application.organization.override.
// @Tags         applications
// @Accept       json
// @Produce      json
// @Security     BearerAuth
// @Param        request body services.CompleteApplicationRequest true "Полные данные заявки"
// @Success      200 {object} services.CompleteApplicationResponse
// @Failure      400 {object} models.HTTPError
// @Failure      401 {object} models.HTTPError
// @Failure      403 {object} models.HTTPError
// @Failure      500 {object} models.HTTPError
// @Router       /applications/submit-complete-application [post]
func (h *ApplicationHandler) SubmitCompleteApplication(c *echo.Context) error {
	username := c.Get("username").(string)

	var req services.CompleteApplicationRequest
	if err := BindAndValidate(c, &req); err != nil {
		return err
	}

	if err := services.ValidateSubmitComposition(req); err != nil {
		return err
	}

	canOverride, err := canOverrideOrganization(c, h.resolver)
	if err != nil {
		return err
	}

	resp, err := h.service.SubmitCompleteApplication(c.Request().Context(), username, req, canOverride)
	if err != nil {
		return err
	}
	return RespondSuccess(c, resp)
}

// GetUnreadCount godoc
// @Summary      Количество непрочитанных заявок
// @Description  Возвращает количество непрочитанных активных заявок для текущего пользователя.
// @Tags         applications
// @Produce      json
// @Security     BearerAuth
// @Success      200 {object} models.UnreadCountResponse
// @Failure      401 {object} models.HTTPError
// @Failure      500 {object} models.HTTPError
// @Router       /applications/unread-count [get]
func (h *ApplicationHandler) GetUnreadCount(c *echo.Context) error {
	username := c.Get("username").(string)

	resp, err := h.service.GetUnreadCount(c.Request().Context(), username)
	if err != nil {
		return err
	}
	return RespondSuccess(c, resp)
}

// GetUserStatusUpdatesCount godoc
// @Summary      Число заявок ЛК с обновлённым статусом
// @Description  Счётчик для чипа "Обновления" в ЛК (#1349): заявки пользователя (его или
// @Description  организации), чей статус/подтверждение менялись после последнего просмотра.
// @Description  Вкладка кабинета сужает счёт так же, как список (#2339).
// @Tags         applications
// @Produce      json
// @Security     BearerAuth
// @Param        sender_user_id  query int false "Вкладка «Мои заявки»: считать только заявки этого автора"
// @Param        organization_id query int false "Вкладка «Организация»: считать только заявки этой организации"
// @Success      200 {object} models.StatusUpdatesCountResponse
// @Failure      400 {object} models.HTTPError
// @Failure      401 {object} models.HTTPError
// @Failure      500 {object} models.HTTPError
// @Router       /applications/user/status-updates-count [get]
func (h *ApplicationHandler) GetUserStatusUpdatesCount(c *echo.Context) error {
	username := c.Get("username").(string)

	var filter services.ApplicationFilter
	if err := c.Bind(&filter); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid query parameters")
	}

	resp, err := h.service.GetUserStatusUpdatesCount(c.Request().Context(), username, filter)
	if err != nil {
		return err
	}
	return RespondSuccess(c, resp)
}

// ApplicationOperationStatus reads a minimal committed result without replaying a write.
func (h *ApplicationHandler) ApplicationOperationStatus(c *echo.Context) error {
	var req services.ApplicationOperationStatusRequest
	if err := BindAndValidate(c, &req); err != nil {
		return err
	}
	if req.Scope != "application.submit" {
		if h.resolver == nil {
			return echo.NewHTTPError(http.StatusServiceUnavailable, "Проверка доступа временно недоступна")
		}
		permissions, err := h.resolver.ResolveFresh(c.Request().Context(), GetUserID(c))
		if err != nil {
			return err
		}
		if !permissions.Has(services.KeyActionSupplementApplication) {
			return echo.NewHTTPError(http.StatusForbidden, "Доступ запрещён")
		}
	}
	result, err := services.LookupApplicationOperationStatus(c.Request().Context(), h.service, c.Get("username").(string), req)
	if err != nil {
		return err
	}
	return RespondSuccess(c, result)
}
