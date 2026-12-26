package handlers_test

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestDeviceRevokePermission_PersonalAdminOnly(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	super := testutil.AuthHeader(testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID))
	admin := testutil.AuthHeader(testutil.RegisterManager(t, e, "device_admin", td.OrgID, td.CompanyID))
	testutil.RegisterUser(t, e, "device_employee", "password123456789012345678901234", 1, td.OrgID, td.CompanyID)
	target := fetchUser(t, db, "device_admin")
	employee := fetchUser(t, db, "device_employee")
	root := fetchUser(t, db, "testadmin")
	const key = services.KeyDevicesRevoke
	ctx := context.Background()
	resolver := services.NewPermissionResolver(db)
	has := func(id int) bool {
		t.Helper()
		set, err := resolver.ResolveFresh(ctx, id)
		require.NoError(t, err)
		return set.Has(key)
	}
	write := func(headers http.Header, id int, permission, value string, status int) {
		t.Helper()
		body := fmt.Sprintf(`{"permissions":[{"key":%q,"value":%q}]}`, permission, value)
		rec := testutil.PUT(t, e, fmt.Sprintf("/permissions/user/%d", id), body, headers)
		require.Equal(t, status, rec.Code, rec.Body.String())
	}
	mine := func() models.MyPermissionsResponse {
		t.Helper()
		rec := testutil.GET(t, e, "/permissions/my", admin)
		require.Equal(t, http.StatusOK, rec.Code)
		return testutil.ParseResponse[models.MyPermissionsResponse](t, rec)
	}

	require.True(t, has(root.ID))
	require.False(t, has(target.ID))
	require.Contains(t, mine().Denied, key)
	write(admin, target.ID, key, "allow", http.StatusForbidden)
	write(super, root.ID, key, "allow", http.StatusForbidden)
	write(super, employee.ID, key, "allow", http.StatusForbidden)
	write(super, target.ID, key, "read", http.StatusBadRequest)
	require.False(t, has(target.ID))
	require.False(t, has(employee.ID))

	write(super, target.ID, key, "allow", http.StatusOK)
	require.True(t, has(target.ID))
	require.Contains(t, mine().Permissions, models.MyPermissionItem{Key: key, Value: "allow", Source: services.SourceOverride})
	require.NotContains(t, mine().Denied, key)
	write(super, target.ID, services.KeyPageAdminUsers, "deny", http.StatusOK)
	require.False(t, has(target.ID))
	require.Contains(t, mine().Denied, key)
	write(super, target.ID, services.KeyPageAdminUsers, "allow", http.StatusOK)
	require.True(t, has(target.ID))
	write(super, target.ID, key, "deny", http.StatusOK)
	require.False(t, has(target.ID))

	write(super, target.ID, key, "allow", http.StatusOK)
	groups := services.NewPermissionGroupService(db, resolver)
	require.NoError(t, groups.SetUserAdmin(ctx, target.ID, false))
	require.False(t, has(target.ID))
	require.NoError(t, groups.SetUserAdmin(ctx, target.ID, true))
	require.False(t, has(target.ID))
}

func TestDeviceRevokePermission_NoRoleOrGroup(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	testutil.SeedTestData(t, db)
	ctx := context.Background()
	keys := []string{services.KeyDevicesRevoke}
	resolver := services.NewPermissionResolver(db)
	groups := services.NewPermissionGroupService(db, resolver)
	_, err := groups.Create(ctx, models.CreatePermissionGroupRequest{Name: "Device grant", Keys: keys})
	require.Error(t, err)
	group, err := groups.Create(ctx, models.CreatePermissionGroupRequest{Name: "Device group", Keys: []string{services.KeyPageAdminUsers}})
	require.NoError(t, err)
	require.Error(t, groups.Update(ctx, group.ID, models.UpdatePermissionGroupRequest{Name: group.Name, Keys: keys}))
	unchanged, err := groups.Get(ctx, group.ID)
	require.NoError(t, err)
	require.Equal(t, group.Keys, unchanged.Keys)

	role := models.Role{Code: "device_role", Name: "Device role"}
	require.NoError(t, db.Create(&role).Error)
	require.Error(t, services.NewRoleService(db, resolver).SetPermissions(ctx, role.ID, keys))
}
