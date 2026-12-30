package handlers_test

import (
	"net/http"
	"testing"
	"time"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestApplicationCenterAttachmentTypes(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	for _, name := range []string{"types_owner", "types_viewer"} {
		testutil.RegisterUser(t, e, name, "password123", 1, td.OrgID, td.CompanyID)
		grantPermission(t, db, name, services.KeyPageCenter)
	}
	ownerID := userIDByName(t, db, "types_owner")
	viewerID := userIDByName(t, db, "types_viewer")
	grantPermission(t, db, "types_viewer", services.KeyCenterArchive)
	require.NoError(t, db.Create(&models.UserPermissionOverride{
		UserID: ownerID, PermissionKey: services.KeyCenterArchive, Value: "deny",
	}).Error)
	owner, _ := testutil.LoginUser(t, e, "types_owner", "password123")
	viewer, _ := testutil.LoginUser(t, e, "types_viewer", "password123")

	// Проверяем и состав, и пять полей ответа, включая явное is_active=false.
	options := make(map[int]map[string]any)
	kind := func(name, label string, active bool) int {
		t.Helper()
		id := seedUniqueAttachment(t, db, "items", name, label)
		title := "Заявка на " + label
		require.NoError(t, db.Model(&models.UniqueAttachment{}).Where("id = ?", id).
			Updates(map[string]any{"title": title, "is_active": active}).Error)
		options[id] = map[string]any{
			"id": float64(id), "display_name": label, "name": name, "title": title, "is_active": active,
		}
		return id
	}
	unused := kind("types_unused", "Перемещение", true)
	current := kind("types_current", "Ввоз", true)
	shared := kind("types_shared", "Прежний ввоз", false)
	hidden := kind("types_hidden", "Прежний вывоз", false)
	private := kind("types_private", "Доставку", false)
	historical := kind("types_historical", "Перевозку", false)
	kind("types_unbound", "Отменённый ввоз", false)

	// Истёкшие сроки сами по себе не переводят незавершённую заявку в архив.
	expired := time.Now().In(services.MoscowLocation()).AddDate(0, -3, 0).Format(time.DateOnly)
	attach := func(app, typeID int) int {
		t.Helper()
		name, display := "instance_name", "Название конкретного вложения"
		att := models.Attachment{
			ApplicationID: &app, AttachmentType: "items", UniqueAttachmentID: &typeID,
			AttachmentName: &name, AttachmentDisplayName: &display,
			EntryDateFrom: &expired, EntryDateTo: &expired,
		}
		require.NoError(t, db.Create(&att).Error)
		return att.ID
	}
	mixed := seedAttachableApp(t, db, td.OrgID, ownerID, "TYPES-MIX", "Согласование", models.StatusInWork)
	attach(mixed, current)
	attach(mixed, hidden)
	require.NoError(t, db.Create(&models.ApplicationViewer{ApplicationID: mixed, UserID: viewerID}).Error)
	for range 2 {
		id := attach(mixed, shared)
		require.NoError(t, db.Create(&models.ForwardAttachment{
			ApplicationID: mixed, RecipientUserID: viewerID, AttachmentID: id, CreatedBy: &ownerID,
		}).Error)
	}
	attach(seedAttachableApp(t, db, td.OrgID, ownerID, "TYPES-OWN", "Согласование", models.StatusInWork), private)
	attach(seedAttachableApp(t, db, td.OrgID, viewerID, "TYPES-OLD", "Согласовано", models.StatusCompleted), historical)
	attach(seedAttachableApp(t, db, td.OrgID, ownerID, "TYPES-OTHER", "Согласовано", models.StatusCompleted), hidden)

	const path = "/applications/attachment-types"
	check := func(t *testing.T, token, archive string, ids ...int) {
		t.Helper()
		rec := testutil.GET(t, e, path+"?archive="+archive, testutil.AuthHeader(token))
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var want []map[string]any
		for _, id := range ids {
			want = append(want, options[id])
		}
		require.ElementsMatch(t, want, testutil.ParseSlice(t, rec))
	}
	t.Run("active_and_partial_forward", func(t *testing.T) {
		check(t, owner, "false", current, unused, shared, hidden, private)
		check(t, viewer, "false", current, unused, shared)
	})
	t.Run("archive_without_export", func(t *testing.T) {
		rec := testutil.GET(t, e, "/applications/export?archive=true", testutil.AuthHeader(viewer))
		require.Equal(t, http.StatusForbidden, rec.Code)
		check(t, viewer, "true", current, unused, historical)
	})
	t.Run("archive_denied", func(t *testing.T) {
		rec := testutil.GET(t, e, path+"?archive=true", testutil.AuthHeader(owner))
		require.Equal(t, http.StatusForbidden, rec.Code)
	})
	t.Run("center_denied", func(t *testing.T) {
		const name = "types_without_center"
		testutil.RegisterUser(t, e, name, "password123", 1, td.OrgID, td.CompanyID)
		grantPermission(t, db, name, services.KeyCenterArchive)
		grantExport(t, db, name)
		require.NoError(t, db.Create(&models.UserPermissionOverride{
			UserID: userIDByName(t, db, name), PermissionKey: services.KeyPageCenter, Value: "deny",
		}).Error)
		token, _ := testutil.LoginUser(t, e, name, "password123")
		for _, archive := range []string{"false", "true"} {
			rec := testutil.GET(t, e, path+"?archive="+archive, testutil.AuthHeader(token))
			require.Equal(t, http.StatusForbidden, rec.Code, archive)
		}
	})
	t.Run("invalid_query", func(t *testing.T) {
		for _, query := range []string{
			"", "?archive", "?archive=", "?archive=all", "?archive=1", "?archive=TRUE",
			"?archive=false&archive=false", "?archive=true&archive=false",
			"?archive=false&search_query=test", "?archive=true&page=1", "?archive=false&unknown=",
		} {
			rec := testutil.GET(t, e, path+query, testutil.AuthHeader(viewer))
			require.Equal(t, http.StatusBadRequest, rec.Code, query)
		}
	})
}
