package entityarchive

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"systemburo/internal/services"

	"gorm.io/gorm"
)

const userGroupsTable = "user_groups"

// Состав ключа задаёт граф приложения. Колонки из описи не могут превратить
// обычную таблицу с id в таблицу связей или изменить условие поиска конфликта.
func userPairColumn(table string) string {
	switch table {
	case userGroupsTable:
		return "group_id"
	case "user_permission_overrides":
		return "permission_key"
	case "user_notification_preferences":
		return "type_code"
	default:
		return ""
	}
}

func packageRowID(file TableFile, row map[string]any) (int, error) {
	col := userPairColumn(file.Table)
	if col == "" {
		return rowID(row)
	}
	userID, err := integerColumn(row, "user_id")
	if err != nil || userID <= 0 || !containsString(file.Columns, "user_id") {
		return 0, fmt.Errorf("отсутствует или неверен user_id")
	}
	if !containsString(file.Columns, col) {
		return 0, fmt.Errorf("нет колонки %s в описи", col)
	}
	if file.Table == userGroupsTable {
		groupID, err := integerColumn(row, col)
		if err != nil || groupID <= 0 {
			return 0, fmt.Errorf("user_id=%d: неверный group_id", userID)
		}
		return userID, nil
	}
	key, ok := row[col].(string)
	if !ok || strings.TrimSpace(key) == "" {
		return 0, fmt.Errorf("user_id=%d: неверный %s", userID, col)
	}
	if col == "permission_key" {
		value, ok := row["value"].(string)
		if !ok || !containsString(file.Columns, "value") ||
			(key == services.KeyDevicesRevoke && value != "allow" && value != "deny") {
			return 0, fmt.Errorf("user_id=%d, permission_key=%q: неверное значение права", userID, key)
		}
	} else if _, ok := row["enabled"].(bool); !ok || !containsString(file.Columns, "enabled") {
		return 0, fmt.Errorf("user_id=%d, type_code=%q: неверный enabled", userID, key)
	}
	return userID, nil
}

func (t packageTable) rowKey(i int) string {
	col := userPairColumn(t.name)
	if col == "" {
		return fmt.Sprintf("id=%d", t.ids[i])
	}
	if t.name == userGroupsTable {
		return fmt.Sprintf("user_id=%d, group_id=%v", t.ids[i], t.rows[i][col])
	}
	return fmt.Sprintf("user_id=%d, %s=%q", t.ids[i], col, t.rows[i][col])
}

// Ссылка должна вести к своему пользователю из того же пакета. Иначе при
// отсутствии родительской строки внешний ключ мог бы найти местную учётку.
func validateUserPairs(tables []packageTable, orgID int) ([]int, error) {
	users := make(map[int]bool)
	for _, t := range tables {
		if t.name == "users" && containsString(t.columns, "organization_id") {
			for i, row := range t.rows {
				if owner, err := integerColumn(row, "organization_id"); err == nil && owner == orgID {
					users[t.ids[i]] = true
				}
			}
		}
	}

	var groups []int
	seen := make(map[string]bool)
	for _, t := range tables {
		if userPairColumn(t.name) == "" {
			continue
		}
		for i, row := range t.rows {
			if !users[t.ids[i]] {
				return nil, fmt.Errorf("%s (%s): в пакете нет пользователя этой организации", t.name, t.rowKey(i))
			}
			key := t.rowKey(i)
			if seen[key] {
				return nil, fmt.Errorf("%s: повтор ключа (%s)", t.name, key)
			}
			seen[key] = true
			if t.name == userGroupsTable {
				groupID, err := integerColumn(row, "group_id")
				if err != nil {
					return nil, err
				}
				groups = append(groups, groupID)
			}
		}
	}
	slices.Sort(groups)
	return slices.Compact(groups), nil
}

func findPairConflicts(ctx context.Context, db *gorm.DB, t packageTable, col string) (ConflictReport, error) {
	report := ConflictReport{Table: t.name}
	// Ограничиваем число параметров на запрос, сравниваем только полные пары.
	q := "SELECT user_id, " + quoteIdent(col) + "::text AS member FROM " + quoteIdent(t.name) +
		" WHERE (user_id, " + quoteIdent(col) + ") IN ? ORDER BY user_id, " + quoteIdent(col)
	for batch := range slices.Chunk(t.rows, 1000) {
		pairs := make([][]any, len(batch))
		for i, row := range batch {
			pairs[i] = []any{fmt.Sprint(row["user_id"]), fmt.Sprint(row[col])}
		}
		var matches []struct {
			UserID int
			Member string
		}
		if err := db.WithContext(ctx).Raw(q, pairs).Scan(&matches).Error; err != nil {
			return report, fmt.Errorf("проверка занятых ключей %s: %w", t.name, err)
		}
		report.Total += len(matches)
		for _, match := range matches {
			if len(report.Examples) == importConflictExamples {
				break
			}
			report.Examples = append(report.Examples, match.UserID)
			format := "(user_id=%d, %s=%q)"
			if t.name == userGroupsTable {
				format = "(user_id=%d, %s=%s)"
			}
			report.PairExamples = append(report.PairExamples, fmt.Sprintf(format, match.UserID, col, match.Member))
		}
	}
	return report, nil
}
