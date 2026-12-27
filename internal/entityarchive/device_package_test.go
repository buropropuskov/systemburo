package entityarchive

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"

	"systemburo/internal/services"

	"github.com/stretchr/testify/require"
)

func TestLegacyOrganizationPushVerifiedButNeverRestored(t *testing.T) {
	dir, manifest := buildPackage(t, []string{`{"id":1,"name":"Пример"}`})
	body := []byte("{\"id\":2,\"user_id\":3,\"endpoint\":\"https://push.invalid/old\"}\n")
	sum := sha256.Sum256(body)
	file := TableFile{
		Table: "push_subscriptions", Columns: []string{"id", "user_id", "endpoint"},
		File: "tables/push_subscriptions.jsonl", Rows: 1, Bytes: int64(len(body)), SHA256: hex.EncodeToString(sum[:]),
	}
	path := filepath.Join(dir, file.File)
	require.NoError(t, os.WriteFile(path, body, 0o600))
	manifest.Tables = append([]TableFile{file}, manifest.Tables...)
	writeManifestFile(t, dir, manifest)
	result, loaded := verifyStructure(dir, nil)
	require.True(t, loaded)
	require.True(t, result.OK, result.Problems)
	require.NotEmpty(t, result.Warnings)
	restore := restorableTables(result.Manifest)
	require.Len(t, result.Manifest.Tables, 2)
	require.Error(t, checkTablesInGraph(TypeOrganization, result.Manifest.Tables))
	require.NoError(t, checkTablesInGraph(TypeOrganization, restore))
	tables, err := loadPackageTables(dir, restore, nil)
	require.NoError(t, err)
	require.Len(t, tables, 1)
	require.Equal(t, "organizations", tables[0].name)

	// Skipping the import is not permission to skip integrity verification.
	require.NoError(t, os.WriteFile(path, []byte("{}\n"), 0o600))
	result, _ = verifyStructure(dir, nil)
	require.False(t, result.OK)
}

func TestDeviceCredentialsExcludedFromOrganizationGraph(t *testing.T) {
	graph, err := GraphTables(TypeOrganization)
	require.NoError(t, err)
	for _, name := range []string{"browser_devices", "user_devices", "auth_sessions", "login_code_challenges", "push_subscriptions", "refresh_tokens"} {
		require.NotContains(t, graph, name)
		require.Error(t, checkTablesInGraph(TypeOrganization, []TableFile{{Table: name}}))
	}
}

func TestExcludeDeviceGrantsKeepsDenialsAndOtherOverrides(t *testing.T) {
	allow := map[string]any{"permission_key": services.KeyDevicesRevoke, "value": "allow"}
	deny := map[string]any{"permission_key": services.KeyDevicesRevoke, "value": "deny"}
	other := map[string]any{"permission_key": services.KeyPageAdminUsers, "value": "allow"}
	// Exercise the post-decode filter in isolation. Keep row references aligned
	// with the identifiers the loader already supplied.
	users := packageTable{name: "users", rows: []map[string]any{{"username": "fixture"}}, ids: []int{8}}
	overrides := packageTable{name: "user_permission_overrides", rows: []map[string]any{allow, deny, other}, ids: []int{2, 4, 6}}
	kept, skipped := excludeDeviceGrants([]packageTable{overrides, users})
	require.Equal(t, 1, skipped)
	require.Len(t, kept, 2)
	require.Equal(t, []map[string]any{deny, other}, kept[0].rows)
	require.Equal(t, []int{4, 6}, kept[0].ids)
	require.Equal(t, users, kept[1])
	only := packageTable{name: "user_permission_overrides", rows: []map[string]any{allow}, ids: []int{2}}
	kept, skipped = excludeDeviceGrants([]packageTable{only, users})
	require.Equal(t, 1, skipped)
	require.Equal(t, []packageTable{users}, kept)
}
