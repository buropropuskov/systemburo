package entityarchive

import (
	"testing"

	"systemburo/internal/services"

	"github.com/stretchr/testify/require"
)

func TestPurgePairsDetectChangesAtConstantCounts(t *testing.T) {
	dir, m := buildPackage(t, []string{`{"id":1}`})
	add := func(table string, columns []string, rows ...string) {
		t.Helper()
		m = buildPackageWithExtraTable(t, dir, m, table, rows)
		m.Tables[len(m.Tables)-1].Columns = columns
	}
	const rights = "user_permission_overrides"
	const preferences = "user_notification_preferences"
	add(userGroupsTable, []string{"user_id", "group_id"},
		`{"user_id":2,"group_id":7}`, `{"user_id":3,"group_id":8}`)
	add(rights, []string{"user_id", "permission_key", "value"},
		`{"user_id":2,"permission_key":"page.center","value":"deny"}`,
		`{"user_id":2,"permission_key":"action.devices.revoke","value":"allow"}`,
		`{"user_id":3,"permission_key":"action.devices.revoke","value":"deny"}`)
	add(preferences, []string{"user_id", "type_code", "enabled"},
		`{"user_id":3,"type_code":"news_published","enabled":false}`)
	pairs, err := readPurgePairs(dir, m, nil)
	require.NoError(t, err)

	require.NoError(t, pairs.compare(userGroupsTable, []purgePair{{3, "8", ""}, {2, "7", ""}}))
	require.ErrorContains(t, pairs.compare(userGroupsTable, []purgePair{{2, "8", ""}, {3, "7", ""}}), userGroupsTable)

	deny := purgePair{3, services.KeyDevicesRevoke, "deny"}
	allow := purgePair{2, services.KeyDevicesRevoke, "allow"}
	page := purgePair{2, "page.center", "deny"}
	require.NoError(t, pairs.compare(rights, []purgePair{allow, deny, page}))
	require.NoError(t, pairs.compare(rights, []purgePair{deny, page}))
	require.ErrorContains(t, pairs.compare(rights, []purgePair{allow, deny, {2, "page.center", "allow"}}), rights)
	require.ErrorContains(t, pairs.compare(rights, []purgePair{allow, page, {3, services.KeyDevicesRevoke, "allow"}}), rights)

	require.NoError(t, pairs.compare(preferences, []purgePair{{3, "news_published", "false"}}))
	require.ErrorContains(t, pairs.compare(preferences, []purgePair{{3, "news_published", "true"}}), preferences)
	require.ErrorContains(t, pairs.compare(preferences, []purgePair{{2, "news_published", "false"}}), preferences)
}
