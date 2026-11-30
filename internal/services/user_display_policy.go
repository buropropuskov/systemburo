package services

import (
	"context"
	"strings"

	"gorm.io/gorm"
)

const (
	bureauServiceAccountSQL = "users.username = 'buropropuskov' AND users.is_super_admin = true"
	hiddenUserLabel         = "Имя скрыто"
	unnamedUserLabel        = "Пользователь"
)

// userDisplayPolicy keeps consent restrictions separate from an optional receiver
// alias. An alias must not be mistaken for a withdrawn or missing consent.
type userDisplayPolicy struct {
	consent map[int]string
	names   map[int]string
}

func loadUserDisplayPolicy(ctx context.Context, db *gorm.DB) (userDisplayPolicy, error) {
	consent, err := loadConsentMasks(ctx, db)
	if err != nil {
		return userDisplayPolicy{}, err
	}
	names, err := mergeDisplayNameMasks(ctx, db, consent)
	if err != nil {
		return userDisplayPolicy{}, err
	}
	// Public recipient lists show the office even when an administrator creates
	// the application. The editable profile keeps the account's stored fields.
	var office struct {
		ID    int
		Label string
	}
	err = db.WithContext(ctx).Table("users").
		Select("users.id, COALESCE(NULLIF(TRIM(a.display_name), ''), ?) AS label", "Бюро пропусков").
		Joins("LEFT JOIN application_approvers a ON a.user_id = users.id").
		Where(bureauServiceAccountSQL).Limit(1).Scan(&office).Error
	if err != nil {
		return userDisplayPolicy{}, nameMaskUnavailable(err)
	}
	if office.ID != 0 {
		publicNames := make(map[int]string, len(names)+1)
		for id, name := range names {
			publicNames[id] = name
		}
		publicNames[office.ID] = office.Label
		names = publicNames
	}
	return userDisplayPolicy{consent: consent, names: names}, nil
}

func (p userDisplayPolicy) restricted(userID int) bool {
	_, hidden := p.consent[userID]
	return hidden
}

// label never receives authentication identifiers. Only names approved by the
// policy or the generic fallback can reach a public display string.
func (p userDisplayPolicy) label(userID int, last, first, middle *string) string {
	if p.restricted(userID) {
		return hiddenUserLabel
	}
	if name := strings.TrimSpace(p.names[userID]); name != "" {
		return name
	}
	name := strings.TrimSpace(formatFullName(last, first, middle))
	if name == "" {
		return unnamedUserLabel
	}
	return name
}
