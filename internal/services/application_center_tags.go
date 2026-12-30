package services

import (
	"strings"

	"gorm.io/gorm"
)

// Счётчик и фильтр ЧС учитывают одни и те же действующие предупреждения заявки.
const centerBlacklistFlagsSQL = `FROM application_blacklist_flags f
	WHERE f.application_id = a.id
	  AND NOT EXISTS (SELECT 1 FROM application_blacklist_overrides o WHERE o.flag_id = f.id)
	  AND ` + blacklistFlagStillActive

// applyCenterTagFilter сужает выборку заявок до пагинации. Достаточно одного
// выбранного тега. Крыша и парковка учитывают только видимые вложения.
func applyCenterTagFilter(q *gorm.DB, tags []string, viewerID int) *gorm.DB {
	if len(tags) == 0 {
		return q
	}
	conditions := make([]string, 0, len(tags))
	var args []any
	for _, tag := range tags {
		switch tag {
		case "chs":
			conditions = append(conditions, "EXISTS (SELECT 1 "+centerBlacklistFlagsSQL+")")
		case "roof", "parking":
			field := "att.roof_access"
			if tag == "parking" {
				field = "att.free_parking"
			}
			conditions = append(conditions, "EXISTS (SELECT 1 FROM attachments att WHERE att.application_id = a.id AND "+field+" AND ?)")
			args = append(args, attachmentVisibility(viewerID, "att.id"))
		case "important":
			conditions = append(conditions, "u.is_important")
		case "supplement":
			conditions = append(conditions, hasOpenSupplementPredicate)
		default:
			return q.Where("FALSE")
		}
	}
	return q.Where("("+strings.Join(conditions, " OR ")+")", args...)
}
