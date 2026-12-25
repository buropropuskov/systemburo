package handlers_test

import (
	"context"
	"testing"
	"time"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestMarkExpired_RechecksBeforeWrite(t *testing.T) {
	_, base, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, base)
	td := testutil.SeedTestData(t, base)
	db := authIntegrityDB(t, base, nil)
	svc, settings := rotationEnv(t, db)
	now := time.Now().UTC().Truncate(time.Second)
	old := now.AddDate(0, 0, -settings.GetPasswordPolicy().RotationDays-2)
	makeUser := func(name string) int {
		t.Helper()
		return mkRotationUser(t, db, td, name, "", old).ID
	}
	fresh, flagged := makeUser("expiry_fresh"), makeUser("expiry_flagged")
	archived, banned := makeUser("expiry_archived"), makeUser("expiry_banned")
	post, control := makeUser("expiry_post"), makeUser("expiry_control")
	postType := securityTypeID(t, db)
	ids := []int{fresh, flagged, archived, banned, post, control}

	// Меняем записи после отбора, до первой отметки. Так порядок операций
	// воспроизводится без задержек и зависимости от скорости выполнения.
	const callback = "test:expiry_after_selection"
	changed := false
	require.NoError(t, db.Callback().Query().After("gorm:after_query").Register(callback, func(tx *gorm.DB) {
		users, ok := tx.Statement.Dest.(*[]models.User)
		if !ok || changed || tx.Error != nil {
			return
		}
		var selected []int
		for _, u := range *users {
			selected = append(selected, u.ID)
		}
		require.ElementsMatch(t, ids, selected)
		changed = true
		update := func(id int, column string, value any) {
			t.Helper()
			result := base.Table("users").Where("id = ?", id).UpdateColumn(column, value)
			require.NoError(t, result.Error)
			require.EqualValues(t, 1, result.RowsAffected)
		}
		update(fresh, "password_changed_at", now)
		update(flagged, "must_change_password", true)
		update(archived, "is_active", false)
		update(banned, "is_banned", true)
		update(post, "type_id", postType)
	}))
	defer func() { require.NoError(t, db.Callback().Query().Remove(callback)) }()

	result, err := svc.MarkExpired(context.Background())
	require.NoError(t, err)
	require.True(t, changed)
	var current models.User
	require.NoError(t, base.First(&current, fresh).Error)
	require.NotNil(t, current.PasswordChangedAt)
	require.True(t, current.PasswordChangedAt.Equal(now))
	require.False(t, current.MustChangePassword, "новый пароль не должен считаться просроченным")
	require.Equal(t, 1, result.Marked)
	require.Zero(t, result.Failed)
	var marked, events []int
	require.NoError(t, base.Model(&models.User{}).Where("id IN ? AND must_change_password", ids).Pluck("id", &marked).Error)
	require.ElementsMatch(t, []int{flagged, control}, marked)
	require.NoError(t, base.Model(&models.AuditLog{}).Where("entity_type = ? AND entity_id IN ? AND action = ?", models.AuditEntityUser, ids, models.UserActionPasswordExpired).Pluck("entity_id", &events).Error)
	require.Equal(t, []int{control}, events)
}
