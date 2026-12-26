package entityarchive

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"

	"systemburo/internal/models"

	"gorm.io/gorm"
)

// Сопоставляем только исходный ID, точное имя и все разрешения и запреты.
// Локальные даты и описание не влияют на полномочия. Порядок ключей карты
// при сериализации JSON определён и не зависит от сортировки строк в БД.
type groupDefinition struct {
	ID     int               `json:"id"`
	Name   string            `json:"name"`
	Grants map[string]string `json:"grants"`
}

func (g groupDefinition) fingerprint() (string, error) {
	b, err := json.Marshal(g)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
}

func organizationGroupFingerprints(ctx context.Context, db *gorm.DB, orgID int, lock bool) (map[int]string, error) {
	var ids []int
	q := "SELECT DISTINCT group_id FROM user_groups WHERE user_id IN (" + orgUsers + ") ORDER BY group_id"
	if err := db.WithContext(ctx).Raw(q, sql.Named("org", orgID)).Scan(&ids).Error; err != nil {
		return nil, fmt.Errorf("чтение user_groups: %w", err)
	}
	return groupFingerprints(ctx, db, ids, lock)
}

func groupFingerprints(ctx context.Context, db *gorm.DB, ids []int, lock bool) (map[int]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	// На применении защищаем проверенные группы до конца транзакции.
	// FOR UPDATE блокирует и новые ссылки FK на группу, FOR SHARE на
	// действующих назначениях исключает замену или удаление их значений.
	groupsSQL := "SELECT id, name FROM permission_groups WHERE id IN ? ORDER BY id"
	grantsSQL := "SELECT group_id, permission_key, value FROM permission_group_grants WHERE group_id IN ? ORDER BY group_id, permission_key"
	if lock {
		groupsSQL += " FOR UPDATE"
		grantsSQL += " FOR SHARE"
	}
	var groups []models.PermissionGroup
	if err := db.WithContext(ctx).Raw(groupsSQL, ids).Scan(&groups).Error; err != nil {
		return nil, fmt.Errorf("проверка справочника для user_groups: %w", err)
	}
	var grants []models.PermissionGroupGrant
	if err := db.WithContext(ctx).Raw(grantsSQL, ids).Scan(&grants).Error; err != nil {
		return nil, fmt.Errorf("проверка прав для user_groups: %w", err)
	}
	definitions := make(map[int]groupDefinition, len(groups))
	for _, g := range groups {
		definitions[g.ID] = groupDefinition{ID: g.ID, Name: g.Name, Grants: make(map[string]string)}
	}
	for _, grant := range grants {
		group, ok := definitions[grant.GroupID]
		if !ok {
			return nil, fmt.Errorf("user_groups: group_id=%d отсутствует в справочнике", grant.GroupID)
		}
		group.Grants[grant.PermissionKey] = grant.Value
	}
	result := make(map[int]string, len(ids))
	for _, id := range ids {
		group, ok := definitions[id]
		if !ok {
			return nil, fmt.Errorf("user_groups: group_id=%d отсутствует в справочнике", id)
		}
		digest, err := group.fingerprint()
		if err != nil {
			return nil, fmt.Errorf("отпечаток user_groups, group_id=%d: %w", id, err)
		}
		result[id] = digest
	}
	return result, nil
}

func checkImportGroups(ctx context.Context, db *gorm.DB, ids []int, m Manifest, lock bool) error {
	actual, err := groupFingerprints(ctx, db, ids, lock)
	if err != nil {
		return err
	}
	return compareGroups(m.PermissionGroupFingerprints, actual)
}

func checkPurgeGroups(ctx context.Context, db *gorm.DB, m Manifest, lock bool) error {
	if len(m.PermissionGroupFingerprints) == 0 {
		return nil
	}
	actual, err := organizationGroupFingerprints(ctx, db, m.ID, lock)
	if err != nil {
		return err
	}
	return compareGroups(m.PermissionGroupFingerprints, actual)
}

func compareGroups(expected, actual map[int]string) error {
	for id, digest := range actual {
		if expected[id] != digest {
			return fmt.Errorf("user_groups: group_id=%d, название или права группы не совпадают с пакетом", id)
		}
	}
	if len(expected) != len(actual) {
		return fmt.Errorf("user_groups: набор групп не совпадает с описью пакета")
	}
	return nil
}
