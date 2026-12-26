package services

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFullApplicationNumber(t *testing.T) {
	const key = "20261227/001"
	for _, raw := range []string{key, "№" + key, " №  " + key + " ", "№\u00a0" + key, "№\u202f" + key} {
		require.Equal(t, key, fullApplicationNumber(raw))
	}
	for _, suffix := range []string{"1", "01", "1000", strings.Repeat("9", 39)} {
		number := "20261227/" + suffix
		require.Equal(t, number, fullApplicationNumber("№ "+number))
	}
	for _, raw := range []string{
		"001", "20261227", "20261227/", "2026122/001", "20261227/0О1",
		"№№" + key, key + "%", "20261227/" + strings.Repeat("9", 40),
		strings.Repeat(" ", searchMaxQueryLen) + key, key + " груз", "В 002 ВВ 799",
	} {
		require.Empty(t, fullApplicationNumber(raw), raw)
	}
}

func TestFullApplicationNumberConditions(t *testing.T) {
	const key = "20261227/001"
	center, args := centerSearchCondition("№ "+key, true, 42)
	global, values := applicationSearchCondition(key, 42)
	require.Equal(t, "a.application_number ~ ?", center)
	require.Equal(t, center, global)
	require.Equal(t, args, values)
	require.Len(t, args, 1)
	pattern := args[0].(string)
	for _, stored := range []string{key, "№" + key, "№ " + key, " №\u00a0" + key + " "} {
		require.Regexp(t, pattern, stored)
	}
	for _, stored := range []string{"20261227/01", "20261227/002", key + "0", "20261226/001", "см. " + key} {
		require.NotRegexp(t, pattern, stored)
	}
	for _, raw := range []string{"001", "20261227", "27.12.2026", key + " груз"} {
		center, _ = centerSearchCondition(raw, true, 42)
		global, _ = applicationSearchCondition(raw, 42)
		require.Contains(t, center, "a.message")
		require.Contains(t, global, "a.message")
	}
}

func TestFullApplicationNumberRanksVisibleGroup(t *testing.T) {
	s := searchService{providers: []searchProvider{uniqueCarSearchProvider{}, applicationSearchProvider{}}}
	const key = "20261227/001"
	results := map[SearchEntityType][]SearchItem{
		SearchTypeCars:         {{Type: SearchTypeCars, Title: "Автомобиль"}},
		SearchTypeApplications: {{Type: SearchTypeApplications, Title: "Заявка № " + key}},
	}
	set := PermissionSet{allows: map[string]string{KeyEntityCarsRead: SourceRole, KeyPagePersonal: SourceRole}}
	got := s.assemble(key, 5, s.selectProviders(set, nil), results, nil)
	require.Len(t, got.Groups, 2)
	require.Equal(t, SearchTypeApplications, got.Groups[0].Type)
	require.Equal(t, scoreExact, got.Groups[0].Items[0].Score)
	require.Equal(t, SearchTypeCars, got.Groups[1].Type)
	delete(set.allows, KeyPagePersonal)
	got = s.assemble(key, 5, s.selectProviders(set, nil), results, nil)
	require.Len(t, got.Groups, 1)
	require.Equal(t, SearchTypeCars, got.Groups[0].Type)
}
