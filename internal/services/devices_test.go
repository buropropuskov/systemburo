package services

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"systemburo/internal/models"
)

func TestDeviceLabel(t *testing.T) {
	label, err := deviceLabel("  Домашний ноутбук  ")
	require.NoError(t, err)
	require.Equal(t, "Домашний ноутбук", label)
	_, err = deviceLabel(strings.Repeat("Я", 64))
	require.NoError(t, err)
	for _, bad := range []string{"", "  ", "компьютер\n", "\tобщий", "а\x00б", "\u202eabc", "а\u2028б", strings.Repeat("Я", 65)} {
		_, err = deviceLabel(bad)
		require.Error(t, err)
	}
}

func TestAuthorizeDeviceAdminRequiresHigherRankBeforePermissions(t *testing.T) {
	admin := &models.User{ID: 1, IsAdmin: true, IsActive: true}
	for _, target := range []*models.User{admin, {ID: 2, IsAdmin: true}, {ID: 3, IsSuperAdmin: true}} {
		require.Error(t, authorizeDeviceAdmin(t.Context(), nil, admin, target))
	}
	require.Error(t, authorizeDeviceAdmin(t.Context(), nil, &models.User{ID: 4, IsActive: true}, &models.User{ID: 5}))
}
