package services

import (
	"context"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/labstack/echo/v5"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"systemburo/internal/models"
)

// CenterFilter задаётся только обработчиком Центра. Фильтры ЛК и ручной
// привязки не принимают эти параметры через автоматическую привязку полей.
type CenterFilter struct {
	Types         []int
	AllTypes      bool
	Tags          []string
	Work, Mode    string
	Exact         bool
	PartyTypes    []string
	SenderTypeIDs []int
	Sender        string
	Either        bool
}

func parseCenterIDs(raw string) ([]int, bool) {
	var values []int
	used := map[int]bool{}
	ids := strings.Split(raw, ",")
	if len(ids) > 100 {
		return nil, false
	}
	for _, id := range ids {
		n, err := strconv.ParseUint(strings.TrimSpace(id), 10, 31)
		if err != nil || n == 0 {
			return nil, false
		}
		if !used[int(n)] {
			used[int(n)] = true
			values = append(values, int(n))
		}
	}
	return values, true
}

func (f CenterFilter) HasParty() bool { return len(f.PartyTypes) > 0 }

func (f CenterFilter) HasSender() bool { return f.Sender != "" || len(f.SenderTypeIDs) > 0 }

// Проверяем справочник после проверки прав. Если тип уже удалён, нельзя
// молча продолжить с частью условий или выгрузить другой набор заявок.
func (s *applicationService) validateCenterFilter(ctx context.Context, filter ApplicationFilter) error {
	if err := filter.ValidateDates(); err != nil {
		return err
	}
	ids := filter.Center.SenderTypeIDs
	if len(ids) == 0 {
		return nil
	}
	var count int64
	if err := s.db.WithContext(ctx).Model(&models.UserType{}).Where("id IN ?", ids).Count(&count).Error; err != nil {
		return echo.NewHTTPError(500, "Не удалось проверить типы отправителей")
	}
	if count != int64(len(ids)) {
		return echo.NewHTTPError(400, "Проверьте выбранные типы отправителей")
	}
	return nil
}

func ParseCenterFilter(values url.Values) (CenterFilter, error) {
	var f CenterFilter
	bad := echo.NewHTTPError(400, "Проверьте условия поиска в Центре заявок")
	for _, k := range []string{"attachment_type_ids", "attachment_match", "tags", "work_query", "work_mode", "work_exact", "tenant_party", "sender_kind", "party_types", "sender_type_ids", "tenant_logic"} {
		if v, ok := values[k]; ok && (len(v) != 1 || strings.TrimSpace(v[0]) == "") {
			return f, bad
		}
	}
	if raw := values.Get("attachment_type_ids"); raw != "" {
		var ok bool
		if f.Types, ok = parseCenterIDs(raw); !ok {
			return f, bad
		}
	}
	if mode := values.Get("attachment_match"); mode != "" {
		if len(f.Types) == 0 || mode != "any" && mode != "all" {
			return f, bad
		}
		f.AllTypes = mode == "all"
	}
	if raw := values.Get("tags"); raw != "" {
		f.Tags = strings.Split(raw, ",")
		if len(f.Tags) > 5 {
			return f, bad
		}
		for _, tag := range f.Tags {
			switch tag {
			case "chs", "roof", "parking", "important", "supplement":
			default:
				return f, bad
			}
		}
	}
	f.Work = strings.TrimSpace(values.Get("work_query"))
	f.Mode = values.Get("work_mode")
	switch f.Mode {
	case "", "any", "all":
	default:
		return f, bad
	}
	if raw := values.Get("work_exact"); raw != "" {
		if raw != "true" && raw != "false" {
			return f, bad
		}
		f.Exact = raw == "true"
	}
	if f.Work == "" && (f.Mode != "" || values.Has("work_exact")) {
		return f, bad
	}
	if f.Work != "" {
		if !f.Exact {
			f.Work = strings.ReplaceAll(f.Work, ";", ",")
		}
		if !utf8.ValidString(f.Work) || utf8.RuneCountInString(f.Work) > 240 || strings.ContainsRune(f.Work, 0) ||
			len(strings.Fields(strings.ReplaceAll(f.Work, ",", " "))) > 24 || strings.Count(f.Work, ",") >= 8 {
			return f, bad
		}
		for _, group := range strings.Split(f.Work, ",") {
			if strings.IndexFunc(group, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) < 0 {
				return f, bad
			}
		}
	}
	if raw := values.Get("tenant_party"); raw != "" {
		if raw != "renter" || values.Has("party_types") {
			return f, bad
		}
		f.PartyTypes = []string{models.OrgTypeTenant}
	}
	if raw := values.Get("party_types"); raw != "" {
		for _, name := range strings.Split(raw, ",") {
			name = strings.TrimSpace(name)
			if !models.IsValidOrgType(name) {
				return f, bad
			}
			if !slices.Contains(f.PartyTypes, name) {
				f.PartyTypes = append(f.PartyTypes, name)
			}
		}
	}
	f.Sender = values.Get("sender_kind")
	switch f.Sender {
	case "", "renter", "bureau":
	default:
		return f, bad
	}
	if raw := values.Get("sender_type_ids"); raw != "" {
		var ok bool
		if f.SenderTypeIDs, ok = parseCenterIDs(raw); !ok || f.Sender != "" {
			return f, bad
		}
	}
	if logic := values.Get("tenant_logic"); logic != "" {
		if !f.HasParty() || !f.HasSender() || logic != "either" && logic != "both" {
			return f, bad
		}
		f.Either = logic == "either"
	}
	return f, nil
}

// Для давних заявок сведения на дату оформления неизвестны.
// NULL среди указанных, но не распознанных сторон оставляем для ручной сверки.
func (f CenterFilter) tenantMatch() clause.Expr {
	party := gorm.Expr(`(CASE WHEN o.type IN ? OR c.type IN ? THEN TRUE
    WHEN (a.organization_id IS NULL AND a.company_id IS NULL)
      OR (a.organization_id IS NOT NULL AND NULLIF(trim(o.type),'') IS NULL)
      OR (a.company_id IS NOT NULL AND NULLIF(trim(c.type),'') IS NULL) THEN NULL
    ELSE FALSE END)`, f.PartyTypes, f.PartyTypes)
	if !f.HasSender() {
		if f.HasParty() {
			return party
		}
		return gorm.Expr("TRUE")
	}
	code := f.Sender
	if code == "bureau" {
		code = "buropropuskov"
	}
	sender := gorm.Expr("((SELECT NULLIF(ut.code,'') FROM user_types ut WHERE ut.id=u.type_id)=?)", code)
	if len(f.SenderTypeIDs) > 0 {
		sender = gorm.Expr("((SELECT ut.id FROM user_types ut WHERE ut.id=u.type_id) IN ?)", f.SenderTypeIDs)
	}
	if !f.HasParty() {
		return sender
	}
	if f.Either {
		return gorm.Expr("(? OR ?)", party, sender)
	}
	return gorm.Expr("(? AND ?)", party, sender)
}

// Если одинаковых полей несколько, выбираем наиболее точное совпадение.
// Запись остаётся одна на вложение, пустое раннее поле не скрывает следующее.
func (f CenterFilter) workJoin() (string, []any) {
	order := ""
	args := []any{workNameFieldPattern}
	if f.Work != "" {
		order = "(?) DESC, (?) DESC, "
		args = append(args, f.matchValue("acv.value", false), f.matchValue("acv.value", true))
	}
	return ` LEFT JOIN LATERAL (
 SELECT acv.value AS name FROM attachment_custom_values acv
 JOIN attachment_custom_fields acf ON acf.id=acv.custom_field_id
 WHERE acv.attachment_id=pick.id AND acf.unique_attachment_id=pick.unique_attachment_id
 AND acf.label ILIKE ? AND NULLIF(trim(acv.value),'') IS NOT NULL
 ORDER BY ` + order + `acf.sort_order, acf.id, acv.id LIMIT 1
) work ON TRUE`, args
}

func (f CenterFilter) workMatch(similar bool) clause.Expr {
	return f.matchValue("work.name", similar)
}

func (f CenterFilter) matchValue(column string, similar bool) clause.Expr {
	if !f.Exact {
		return centerWorkMatch(f.Work, f.Mode, column, similar)
	}
	var parts []string
	var args []any
	for _, topic := range strings.Split(f.Work, ",") {
		parts = append(parts, "?")
		args = append(args, centerWorkMatch(topic, "exact", column, false))
	}
	join := " OR "
	if f.Mode == "all" {
		join = " AND "
	}
	return gorm.Expr("("+strings.Join(parts, join)+")", args...)
}

func (f CenterFilter) matches(viewerID int) clause.Expr {
	sql := "pick.application_id = a.id AND ?"
	args := []any{attachmentVisibility(viewerID, "pick.id")}
	if len(f.Types) > 0 {
		sql += " AND pick.unique_attachment_id IN ?"
		args = append(args, f.Types)
	}
	if f.Work != "" {
		sql += " AND work.name IS NOT NULL AND ?"
		args = append(args, f.workMatch(true))
	}
	return gorm.Expr(sql, args...)
}

func applyCenterFilter(q *gorm.DB, f CenterFilter, viewerID int) *gorm.DB {
	q = applyCenterTagFilter(q, f.Tags, viewerID)
	if f.HasParty() || f.HasSender() {
		q = q.Where("(? IS NOT FALSE)", f.tenantMatch())
	}
	if len(f.Types) == 0 && f.Work == "" {
		return q
	}
	from := " FROM attachments pick"
	var args []any
	if f.Work != "" {
		join, joinArgs := f.workJoin()
		from += join
		args = append(args, joinArgs...)
	}
	args = append(args, f.matches(viewerID))
	if f.AllTypes && len(f.Types) > 1 {
		return q.Where("(SELECT count(DISTINCT pick.unique_attachment_id)"+from+" WHERE ?) = ?", append(args, len(f.Types))...)
	}
	return q.Where("EXISTS (SELECT 1"+from+" WHERE ?)", args...)
}
