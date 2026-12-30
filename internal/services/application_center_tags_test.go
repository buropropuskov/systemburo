package services

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestApplyCenterTagFilter(t *testing.T) {
	// Только сборка запроса, без подключения к тестовой БД.
	db, err := gorm.Open(postgres.New(postgres.Config{Conn: &sql.DB{}}), &gorm.Config{
		DryRun: true, DisableAutomaticPing: true,
	})
	require.NoError(t, err)
	build := func(viewer int, tags ...string) (string, []any) {
		q := db.Table("applications a").Select("a.id").
			Joins("LEFT JOIN users u ON u.id = a.sender_user_id").Where("a.id > ?", 7)
		result := applyCenterTagFilter(q, tags, viewer).Find(&[]struct{ ID int }{})
		require.NoError(t, result.Error)
		return result.Statement.SQL.String(), result.Statement.Vars
	}

	all, args := build(42)
	require.NotContains(t, all, " AND ")
	require.Equal(t, []any{7}, args)
	unknown, _ := build(42, "roof", "unknown")
	require.Contains(t, unknown, "AND FALSE")

	group, args := build(42, "important", "supplement", "chs")
	require.Contains(t, group, "AND (")
	require.Contains(t, group, "u.is_important OR "+hasOpenSupplementPredicate+" OR EXISTS (SELECT 1 FROM application_blacklist_flags f")
	require.Contains(t, group, "NOT EXISTS (SELECT 1 FROM application_blacklist_overrides")
	require.Contains(t, group, blacklistFlagStillActive)
	require.Equal(t, []any{7}, args)

	visible, args := build(42, "roof", "parking")
	require.Contains(t, visible, "att.roof_access")
	require.Contains(t, visible, "att.free_parking")
	require.Equal(t, 2, strings.Count(visible, "fav.attachment_id = att.id"))
	require.Equal(t, []any{7, 42, 42, 42, 42, 42, 42}, args)
	unrestricted, args := build(0, "roof", "parking")
	require.NotContains(t, unrestricted, "forward_attachments")
	require.Equal(t, []any{7}, args)
}
