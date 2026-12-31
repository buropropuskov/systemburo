package services

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestCenterWorkMatchGroups(t *testing.T) {
	const search = "выход на крышу, чистка вентиляции; чистка или замена жироуловителя"
	anyMatch := centerWorkMatch(search, "any", "work.name", false)
	require.Equal(t, []any{
		"выход|доступ", "крыша|кровля",
		"чистка|очистка", "вентиляция|вентканал|вентканалы|вытяжка|воздуховод",
		"чистка|очистка|замена", "жироуловитель",
	}, anyMatch.Vars)
	// Действие и объект в одной группе. Нельзя принять «замену дверей»
	// только по слову «замена».
	require.Equal(t, 3, strings.Count(anyMatch.SQL, " AND "))
	require.Equal(t, 2, strings.Count(anyMatch.SQL, " OR "))
	require.NotContains(t, anyMatch.SQL, "similarity")
	require.NotContains(t, anyMatch.SQL, "осмотр")
	allMatch := centerWorkMatch(search, "all", "work.name", false)
	require.Equal(t, anyMatch.Vars, allMatch.Vars)
	require.Equal(t, 5, strings.Count(allMatch.SQL, " AND "))
	require.NotContains(t, allMatch.SQL, " OR ")
	excluded := centerWorkMatch(search, "exclude", "work.name", true)
	require.Equal(t, anyMatch.Vars, excluded.Vars)
	require.Equal(t, "NOT "+anyMatch.SQL, excluded.SQL)
}

func TestCenterWorkMatchRelated(t *testing.T) {
	for _, test := range []struct{ query, family, review string }{
		{"доступ на кровлю", "выход|доступ", "осмотр"},
		{"замена жиро-уловителя", "замена", "обслуживание"},
		{"чистка ЖИРО   УЛОВИТЕЛЯ", "жироуловитель", "жироловка"},
		{"очистка вентканалов", "вентиляция|вентканал|вентканалы|вытяжка|воздуховод", ""},
	} {
		t.Run(test.query, func(t *testing.T) {
			plain := centerWorkMatch(test.query, "any", "work.name", false)
			require.Contains(t, plain.Vars, test.family)
			wide := centerWorkMatch(test.query, "any", "work.name", true)
			require.Contains(t, wide.SQL, "strict_word_similarity")
			if test.review != "" {
				require.NotContains(t, plain.Vars, test.family+"|"+test.review)
				require.Contains(t, wide.Vars, test.family+"|"+test.review)
			}
		})
	}
	require.NotContains(t, centerWorkMatch("замена дверей", "any", "work.name", true).Vars, "замена|обслуживание")
	require.Equal(t, []any{"насос", "насос", "120000"}, centerWorkMatch("насос 120000", "any", "work.name", true).Vars)
	require.Contains(t, centerWorkMatch("rhsie", "any", "work.name", true).Vars, "rhsie|крыша|кровля")
	require.NotContains(t, centerWorkMatch("120000 щит", "any", "work.name", true).SQL, "similarity")
}

func TestCenterWorkMatchLiteralAndBounds(t *testing.T) {
	for _, raw := range []string{"", "  ", " , ; "} {
		require.Equal(t, "TRUE", centerWorkMatch(raw, "any", "work.name", true).SQL)
	}
	exact := centerWorkMatch("  РЕМОНТ   ЁМКОСТИ-2, цех 3 ", "exact", "work.name", true)
	require.Equal(t, []any{"ремонт емкости 2, цех 3"}, exact.Vars)
	require.Contains(t, exact.SQL, "strpos(")
	require.NotContains(t, exact.SQL, "similarity")
	for _, raw := range []string{"%_\\", "слово' | !(*):", "монтаж_100%"} {
		q := centerWorkMatch(raw, "any", "work.name", true)
		require.NotContains(t, q.SQL, raw)
		require.NotContains(t, q.SQL, "LIKE")
		require.NotEqual(t, "TRUE", q.SQL)
	}
	long := centerWorkMatch(strings.Repeat("оборудование ", 18), "all", "work.name", true)
	require.LessOrEqual(t, strings.Count(long.SQL, "strict_word_similarity"), searchMaxWords)
	require.Equal(t, len(long.Vars), strings.Count(long.SQL, "?"))
}

func TestCenterWorkMatchBinding(t *testing.T) {
	db, err := gorm.Open(postgres.New(postgres.Config{Conn: &sql.DB{}}), &gorm.Config{
		DryRun: true, DisableAutomaticPing: true,
	})
	require.NoError(t, err)
	q := centerWorkMatch("выход на крышу; очистка вентиляции", "any", "work.name", true)
	result := db.Table("work").Select("work.id").Where("work.visible AND ?", q).Find(&[]struct{ ID int }{})
	require.NoError(t, result.Error)
	stmt := result.Statement
	require.Equal(t, q.Vars, stmt.Vars)
	require.NotContains(t, stmt.SQL.String(), "?")
	require.NotContains(t, stmt.SQL.String(), "вентиляции")
	require.Contains(t, stmt.SQL.String(), "work.visible AND (")
}
