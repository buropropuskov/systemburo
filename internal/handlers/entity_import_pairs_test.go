package handlers_test

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"systemburo/internal/crypto"
	"systemburo/internal/entityarchive"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

type rejectImportRecord struct{}

func (rejectImportRecord) Record(context.Context, *gorm.DB, string, *int, string, *int, any) error {
	return fmt.Errorf("отказ до фиксации импорта")
}

func TestEntityImport_OrganizationCompositeKeys(t *testing.T) {
	_, db, uploadDir, cleanup := testutil.SetupTestAppWithUploads(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	f := setupExportFixture(t, db, uploadDir)
	uid := f.app.SenderUserID
	second := models.User{Username: "pair-second", OrganizationID: &f.org.ID}
	require.NoError(t, db.Create(&second).Error)
	var other models.Application
	require.NoError(t, db.Where("organization_id = ?", f.otherOrg.ID).Take(&other).Error)
	neighbor := other.SenderUserID
	foreignFile := models.ApplicationFile{ApplicationID: &other.ID, UploadedBy: neighbor,
		StoredName: "neighbor.bin", FileName: "neighbor.pdf", MimeType: "application/pdf", FileSize: 5}
	require.NoError(t, db.Create(&foreignFile).Error)
	require.NoError(t, os.WriteFile(filepath.Join(uploadDir, "application_files", foreignFile.StoredName), []byte("other"), 0600))

	g := models.PermissionGroup{Name: "Группа переноса"}
	h := models.PermissionGroup{Name: "Дополнительная группа"}
	require.NoError(t, db.Create(&g).Error)
	require.NoError(t, db.Create(&h).Error)
	grants := []models.PermissionGroupGrant{
		{GroupID: g.ID, PermissionKey: "page.center", Value: "allow"},
		{GroupID: g.ID, PermissionKey: "page.cars", Value: "deny"},
	}
	require.NoError(t, db.Create(&grants).Error)
	// В каждой таблице повторяются оба компонента по отдельности.
	groups := []models.UserGroup{
		{UserID: uid, GroupID: g.ID}, {UserID: uid, GroupID: h.ID},
		{UserID: second.ID, GroupID: g.ID}, {UserID: neighbor, GroupID: g.ID},
	}
	prefs := []models.UserNotificationPreference{
		{UserID: uid, TypeCode: "news_published", Enabled: false},
		{UserID: uid, TypeCode: "application_submitted", Enabled: true},
		{UserID: second.ID, TypeCode: "news_published", Enabled: true},
		{UserID: neighbor, TypeCode: "news_published", Enabled: false},
	}
	overrides := []models.UserPermissionOverride{
		{UserID: uid, PermissionKey: "page.center", Value: "allow"},
		{UserID: uid, PermissionKey: "page.cars", Value: "deny"},
		{UserID: second.ID, PermissionKey: services.KeyDevicesRevoke, Value: "deny"},
		{UserID: uid, PermissionKey: services.KeyDevicesRevoke, Value: "allow"},
		{UserID: neighbor, PermissionKey: "page.center", Value: "deny"},
	}
	require.NoError(t, db.Create(&groups).Error)
	require.NoError(t, db.Create(&prefs).Error)
	require.NoError(t, db.Create(&overrides).Error)
	crypt := testExportCrypto(t)
	recorder := services.NewAuditRecorder(db)
	exported, err := entityarchive.Export(t.Context(), db, entityarchive.TypeOrganization, f.org.ID,
		entityarchive.ExportOptions{Root: t.TempDir(), UploadPath: uploadDir, Crypto: crypt, Recorder: recorder,
			Now: time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)})
	require.NoError(t, err)
	verified, err := entityarchive.Verify(t.Context(), db, exported.Dir, crypt, "", 0)
	require.NoError(t, err)
	require.True(t, verified.OK, "%v", verified.Problems)
	rows := map[string]int64{}
	for _, entry := range verified.Manifest.Tables {
		rows[entry.Table] = entry.Rows
	}
	require.EqualValues(t, 3, rows["user_groups"])
	require.EqualValues(t, 3, rows["user_notification_preferences"])
	require.EqualValues(t, 4, rows["user_permission_overrides"])
	require.Len(t, verified.Manifest.Files, 1)
	require.Equal(t, f.file.ID, verified.Manifest.Files[0].RowID)

	// Число назначений осталось прежним, но персональное ограничение изменилось.
	purge := func(apply bool) error {
		_, err := entityarchive.Purge(t.Context(), db, entityarchive.TypeOrganization, f.org.ID, exported.Dir,
			entityarchive.PurgeOptions{Basis: entityarchive.BasisOperator, UploadPath: uploadDir,
				Decrypt: crypt, Recorder: recorder, Apply: apply})
		return err
	}
	require.NoError(t, purge(false))
	require.NoError(t, db.Model(&overrides[1]).Update("value", "allow").Error)
	for _, apply := range []bool{false, true} {
		require.ErrorContains(t, purge(apply), "user_permission_overrides")
		require.True(t, orgExistsInDB(t, db, f.org.ID))
	}
	require.NoError(t, db.Model(&overrides[1]).Update("value", "deny").Error)
	require.NoError(t, purge(true))
	require.False(t, orgExistsInDB(t, db, f.org.ID))

	testutil.CleanDB(t, db)
	dest := t.TempDir()
	files := filepath.Join(dest, "application_files")
	require.NoError(t, os.MkdirAll(files, 0700))
	sentinel := filepath.Join(files, foreignFile.StoredName)
	require.NoError(t, os.WriteFile(sentinel, []byte("local"), 0600))
	checkUntouched := func() {
		t.Helper()
		for _, table := range []string{"organizations", "users", "applications", "application_files",
			"user_groups", "user_permission_overrides", "user_notification_preferences"} {
			var count int64
			require.NoError(t, db.Table(table).Count(&count).Error)
			require.Zero(t, count, table)
		}
		entries, err := os.ReadDir(files)
		require.NoError(t, err)
		require.Len(t, entries, 1)
		data, err := os.ReadFile(sentinel)
		require.NoError(t, err)
		require.Equal(t, "local", string(data))
	}
	run := func(apply bool) (entityarchive.ImportResult, error) {
		return entityarchive.Import(t.Context(), db, exported.Dir, entityarchive.ImportOptions{
			UploadPath: dest, Decrypt: crypt, Recorder: recorder, Apply: apply,
		})
	}
	rejectGroup := func() {
		t.Helper()
		for _, apply := range []bool{false, true} {
			_, err := run(apply)
			require.ErrorContains(t, err, "user_groups")
			require.ErrorContains(t, err, fmt.Sprintf("group_id=%d", g.ID))
			checkUntouched()
		}
	}
	require.NoError(t, db.Create(&models.PermissionGroup{ID: h.ID, Name: h.Name}).Error)
	rejectGroup()
	require.NoError(t, db.Create(&models.PermissionGroup{ID: g.ID, Name: "Другая группа"}).Error)
	require.NoError(t, db.Create(&grants).Error)
	rejectGroup()
	require.NoError(t, db.Model(&g).Update("name", g.Name).Error)
	require.NoError(t, db.Model(&grants[1]).Update("value", "allow").Error)
	rejectGroup()
	require.NoError(t, db.Model(&grants[1]).Update("value", "deny").Error)

	preview, err := run(false)
	require.NoError(t, err)
	require.False(t, preview.Apply)
	require.Empty(t, preview.Conflicts)
	require.Contains(t, strings.Join(preview.Warnings, " "), "Пропущено разрешений на отзыв доступа устройств: 1")
	checkUntouched()
	// Проверка прав уже прошла, но применение откатилось. Повторный запуск
	// не должен наткнуться на файлы предыдущей попытки.
	_, err = entityarchive.Import(t.Context(), db, exported.Dir, entityarchive.ImportOptions{
		UploadPath: dest, Decrypt: crypt, Recorder: rejectImportRecord{}, Apply: true,
	})
	require.ErrorContains(t, err, "отказ до фиксации импорта")
	checkUntouched()
	result, err := run(true)
	require.NoError(t, err)
	require.True(t, result.Apply)
	require.Equal(t, preview.Rows, result.Rows)
	require.Equal(t, 1, result.Files)
	require.Equal(t, preview.Warnings, result.Warnings)
	var restoredGroups []models.UserGroup
	var restoredPrefs []models.UserNotificationPreference
	var restoredOverrides []models.UserPermissionOverride
	require.NoError(t, db.Select("user_id, group_id").Find(&restoredGroups).Error)
	require.NoError(t, db.Select("user_id, type_code, enabled").Find(&restoredPrefs).Error)
	require.NoError(t, db.Select("user_id, permission_key, value").Find(&restoredOverrides).Error)
	for i := range prefs {
		prefs[i].UpdatedAt = time.Time{}
	}
	require.ElementsMatch(t, groups[:3], restoredGroups)
	require.ElementsMatch(t, prefs[:3], restoredPrefs)
	require.ElementsMatch(t, overrides[:3], restoredOverrides)
	var orgs []int
	require.NoError(t, db.Model(&models.Organization{}).Pluck("id", &orgs).Error)
	require.Equal(t, []int{f.org.ID}, orgs)
	var fileIDs []int
	require.NoError(t, db.Model(&models.ApplicationFile{}).Pluck("id", &fileIDs).Error)
	require.Equal(t, []int{f.file.ID}, fileIDs)
	data, err := os.ReadFile(sentinel)
	require.NoError(t, err)
	require.Equal(t, "local", string(data))
	file, err := os.Open(filepath.Join(files, f.file.StoredName))
	require.NoError(t, err)
	defer file.Close()
	reader, err := crypto.NewStreamReader(file, f.dataKey)
	require.NoError(t, err)
	content, err := io.ReadAll(reader)
	require.NoError(t, err)
	require.Equal(t, f.content, content)

	// Для совпадения нужен весь ключ. Один только user_id или group_id недостаточен.
	require.NoError(t, db.Delete(&groups[0]).Error)
	require.NoError(t, db.Delete(&prefs[0]).Error)
	require.NoError(t, db.Delete(&overrides[0]).Error)
	repeated, err := run(false)
	require.Error(t, err)
	conflicts := map[string]int{}
	for _, conflict := range repeated.Conflicts {
		conflicts[conflict.Table] = conflict.Total
	}
	for _, table := range []string{"user_groups", "user_notification_preferences", "user_permission_overrides"} {
		require.Equal(t, 2, conflicts[table], table)
	}
}
