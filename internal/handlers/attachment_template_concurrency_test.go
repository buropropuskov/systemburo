package handlers_test

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestAttachmentTemplateVersionConcurrency(t *testing.T) {
	h := setupSecurityHTTP(t)
	db := h.w.db
	admin := testutil.AuthHeader(h.adminToken)
	uaID, firstID := copySeedTemplate(t, db, "versions", "people", 5, 8)
	var first models.AttachmentTemplate
	require.NoError(t, db.First(&first, firstID).Error)
	data, err := os.ReadFile(first.FilePath)
	require.NoError(t, err)
	second := models.AttachmentTemplate{
		UniqueAttachmentID: uaID, FilePath: filepath.Join(t.TempDir(), "second.xlsx"),
		OriginalFileName: "second.xlsx", ListStartRow: 5, ListEndRow: 8, MaxListRows: 4,
		Mappings: []models.AttachmentTemplateMapping{{CellRef: "A1", FieldPath: "application.organization"}},
	}
	require.NoError(t, os.WriteFile(second.FilePath, data, 0600))
	require.NoError(t, db.Create(&second).Error)
	require.NoError(t, db.Model(&second).UpdateColumn("is_active", false).Error)

	base := fmt.Sprintf("/attachments/%d/template", uaID)
	firstURL := fmt.Sprintf("%s/%d", base, firstID)
	secondURL := fmt.Sprintf("%s/%d", base, second.ID)
	old := fmt.Sprintf("?expected_active_id=%d", firstID)
	fresh := fmt.Sprintf("?expected_active_id=%d", second.ID)
	put := func(path string, status int) {
		t.Helper()
		rec := testutil.PUT(t, h.e, path, "", admin)
		require.Equal(t, status, rec.Code, rec.Body.String())
	}
	remove := func(path string, status int) {
		t.Helper()
		rec := testutil.DELETE(t, h.e, path, admin)
		require.Equal(t, status, rec.Code, rec.Body.String())
	}
	for _, query := range []string{"", "-1", "NaN", "1.5", "0&expected_active_id=0"} {
		remove(secondURL+"?expected_active_id="+query, http.StatusBadRequest)
	}
	put(base+"/deactivate?expected_active_id=0", http.StatusConflict)
	put(secondURL+"/activate"+old, http.StatusOK)

	// Вторая вкладка помнит первую версию. Не разрешаем ни удаление
	// включённого в другой вкладке файла, ни откат, ни выключение.
	remove(secondURL+old, http.StatusConflict)
	remove(firstURL+old, http.StatusConflict)
	put(firstURL+"/activate"+old, http.StatusConflict)
	put(base+"/deactivate"+old, http.StatusConflict)
	// И при актуальном снимке удалять рабочий бланк нельзя.
	remove(secondURL+fresh, http.StatusConflict)
	var active []int
	require.NoError(t, db.Model(&models.AttachmentTemplate{}).
		Where("unique_attachment_id = ? AND is_active = ?", uaID, true).Pluck("id", &active).Error)
	require.Equal(t, []int{second.ID}, active)
	require.FileExists(t, first.FilePath)
	require.FileExists(t, second.FilePath)
	var mappings []models.AttachmentTemplateMapping
	require.NoError(t, db.Where("template_id = ?", second.ID).Find(&mappings).Error)
	require.Len(t, mappings, 1)
	require.Equal(t, "application.organization", mappings[0].FieldPath)

	remove(firstURL+fresh, http.StatusOK)
	require.NoFileExists(t, first.FilePath)
	put(base+"/deactivate"+fresh, http.StatusOK)
	put(secondURL+"/activate"+fresh, http.StatusConflict)
	put(secondURL+"/activate?expected_active_id=0", http.StatusOK)
	require.FileExists(t, second.FilePath)
}
