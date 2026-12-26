package entityarchive

import (
	"encoding/json"
	"strings"
	"testing"

	"systemburo/internal/services"

	"github.com/stretchr/testify/require"
)

func TestUserPairsInPackage(t *testing.T) {
	dir, m := buildPackage(t, []string{`{"id":1,"name":"Организация"}`})
	add := func(table string, columns []string, rows ...string) {
		t.Helper()
		m = buildPackageWithExtraTable(t, dir, m, table, rows)
		m.Tables[len(m.Tables)-1].Columns = columns
	}
	add("users", []string{"id", "organization_id"},
		`{"id":2,"organization_id":1}`, `{"id":3,"organization_id":1}`)
	add(userGroupsTable, []string{"user_id", "group_id"},
		`{"user_id":2,"group_id":7}`, `{"user_id":2,"group_id":9}`, `{"user_id":3,"group_id":7}`)
	add("user_notification_preferences", []string{"user_id", "type_code", "enabled"},
		`{"user_id":2,"type_code":"news_published","enabled":false}`)
	add("user_permission_overrides", []string{"user_id", "permission_key", "value"},
		`{"user_id":2,"permission_key":"action.devices.revoke","value":"allow"}`,
		`{"user_id":2,"permission_key":"page.center","value":"allow"}`,
		`{"user_id":3,"permission_key":"action.devices.revoke","value":"deny"}`)
	writeManifestFile(t, dir, m)

	// У прежних пакетов с группами нет данных для безопасного сопоставления.
	for _, fingerprints := range []map[int]string{
		nil,
		{7: strings.Repeat("f", 64)},
		{7: strings.Repeat("z", 64), 9: strings.Repeat("a", 64)},
	} {
		m.PermissionGroupFingerprints = fingerprints
		writeManifestFile(t, dir, m)
		res, loaded := verifyStructure(dir, nil)
		require.True(t, loaded)
		require.False(t, res.OK)
		require.Contains(t, strings.Join(res.Problems, " "), "user_groups: group_id=")
	}
	m.PermissionGroupFingerprints = map[int]string{7: strings.Repeat("a", 64), 9: strings.Repeat("b", 64)}
	writeManifestFile(t, dir, m)
	verified, loaded := verifyStructure(dir, nil)
	require.True(t, loaded)
	require.True(t, verified.OK, verified.Problems)
	tables, err := loadPackageTables(dir, verified.Manifest.Tables, nil)
	require.NoError(t, err)
	tables, skipped := excludeDeviceGrants(tables)
	require.Equal(t, 1, skipped)
	ids, err := validateUserPairs(tables, m.ID)
	require.NoError(t, err)
	require.Equal(t, []int{7, 9}, ids)
	require.Equal(t, "user_id=2, group_id=9", tables[2].rowKey(1))
	require.Equal(t, false, tables[3].rows[0]["enabled"])
	require.Equal(t, []int{2, 3}, tables[4].ids)
	require.Equal(t, "page.center", tables[4].rows[0]["permission_key"])
	require.Equal(t, services.KeyDevicesRevoke, tables[4].rows[1]["permission_key"])
	require.Equal(t, "deny", tables[4].rows[1]["value"])
	require.Equal(t, `user_id=3, permission_key="action.devices.revoke"`, tables[4].rowKey(1))

	_, err = validateUserPairs(tables, 8)
	require.ErrorContains(t, err, "нет пользователя")
	_, err = validateUserPairs(append(tables, tables[2]), m.ID)
	require.ErrorContains(t, err, "повтор ключа")
}

func TestUserPairsRejectIncompleteKeys(t *testing.T) {
	n := json.Number("3")
	for _, tc := range []struct {
		table   string
		columns []string
		row     map[string]any
	}{
		{"users", []string{"user_id", "group_id"}, map[string]any{"user_id": n, "group_id": n}},
		{userGroupsTable, []string{"user_id"}, map[string]any{"user_id": n, "group_id": n}},
		{userGroupsTable, []string{"user_id", "group_id"}, map[string]any{"user_id": n, "group_id": "3"}},
		{userGroupsTable, []string{"user_id", "group_id"}, map[string]any{"id": n, "group_id": n}},
		{"user_notification_preferences", []string{"user_id", "type_code", "enabled"},
			map[string]any{"user_id": n, "type_code": "", "enabled": true}},
		{"user_permission_overrides", []string{"user_id", "permission_key", "value"},
			map[string]any{"user_id": n, "permission_key": services.KeyDevicesRevoke, "value": "read"}},
	} {
		_, err := packageRowID(TableFile{Table: tc.table, Columns: tc.columns}, tc.row)
		require.Error(t, err, "%s: %v", tc.table, tc.row)
	}
}

func TestGroupDefinitionMatchesOnlyExactPermissions(t *testing.T) {
	original := groupDefinition{ID: 1, Name: "Группа", Grants: map[string]string{"a": "allow", "b": "deny"}}
	digest, err := original.fingerprint()
	require.NoError(t, err)
	reordered := groupDefinition{ID: 1, Name: "Группа", Grants: map[string]string{"b": "deny", "a": "allow"}}
	same, err := reordered.fingerprint()
	require.NoError(t, err)
	expected := map[int]string{1: digest}
	require.NoError(t, compareGroups(expected, map[int]string{1: same}))
	require.Error(t, compareGroups(expected, nil))
	for _, g := range []groupDefinition{
		{ID: 1, Name: "Другая", Grants: original.Grants},
		{ID: 2, Name: original.Name, Grants: original.Grants},
		{ID: 1, Name: original.Name, Grants: map[string]string{"a": "allow", "b": "allow"}},
		{ID: 1, Name: original.Name, Grants: map[string]string{"a": "allow"}},
	} {
		different, err := g.fingerprint()
		require.NoError(t, err)
		require.ErrorContains(t, compareGroups(expected, map[int]string{g.ID: different}), "group_id=")
	}
}
