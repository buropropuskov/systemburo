package services

import (
	"net/url"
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
	Types      []int
	AllTypes   bool
	Tags       []string
	Work, Mode string
	Exact      bool
	Party      bool
	Sender     string
	Either     bool
}

func ParseCenterFilter(values url.Values) (CenterFilter, error) {
	var f CenterFilter
	bad := echo.NewHTTPError(400, "Проверьте условия поиска в Центре заявок")
	for _, k := range []string{"attachment_type_ids", "attachment_match", "tags", "work_query", "work_mode", "work_exact", "tenant_party", "sender_kind", "tenant_logic"} {
		if v, ok := values[k]; ok && (len(v) != 1 || strings.TrimSpace(v[0]) == "") {
			return f, bad
		}
	}
	if raw := values.Get("attachment_type_ids"); raw != "" {
		used := map[int]bool{}
		ids := strings.Split(raw, ",")
		if len(ids) > 100 {
			return f, bad
		}
		for _, id := range ids {
			n, err := strconv.ParseUint(strings.TrimSpace(id), 10, 31)
			if err != nil || n == 0 {
				return f, bad
			}
			if !used[int(n)] {
				used[int(n)] = true
				f.Types = append(f.Types, int(n))
			}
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
		if raw != "renter" {
			return f, bad
		}
		f.Party = true
	}
	f.Sender = values.Get("sender_kind")
	switch f.Sender {
	case "", "renter", "bureau":
	default:
		return f, bad
	}
	if logic := values.Get("tenant_logic"); logic != "" {
		if !f.Party || f.Sender == "" || logic != "either" && logic != "both" {
			return f, bad
		}
		f.Either = logic == "either"
	}
	return f, nil
}

// Для давних заявок сведения на дату оформления неизвестны.
// NULL среди указанных, но не распознанных сторон оставляем для ручной сверки.
func (f CenterFilter) tenantMatch() clause.Expr {
	party := gorm.Expr(`(CASE WHEN o.type=? OR c.type=? THEN TRUE
    WHEN (a.organization_id IS NULL AND a.company_id IS NULL)
      OR (a.organization_id IS NOT NULL AND NULLIF(trim(o.type),'') IS NULL)
      OR (a.company_id IS NOT NULL AND NULLIF(trim(c.type),'') IS NULL) THEN NULL
    ELSE FALSE END)`, models.OrgTypeTenant, models.OrgTypeTenant)
	if f.Sender == "" {
		if f.Party {
			return party
		}
		return gorm.Expr("TRUE")
	}
	code := f.Sender
	if code == "bureau" {
		code = "buropropuskov"
	}
	sender := gorm.Expr("((SELECT NULLIF(ut.code,'') FROM user_types ut WHERE ut.id=u.type_id)=?)", code)
	if !f.Party {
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
	if f.Party || f.Sender != "" {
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
