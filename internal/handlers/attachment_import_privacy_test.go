package handlers_test

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"systemburo/internal/middleware"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
)

func TestAttachmentImportListNoSourceRetention(t *testing.T) {
	valid := importCarRow{number: "А123ВС077", mark: "Test"}
	invalid := importCarRow{number: "INVALID", mark: "Test"}
	for _, tc := range []struct {
		name     string
		rows     []importCarRow
		status   int
		accepted int
	}{
		{"accepted", []importCarRow{valid}, http.StatusOK, 1},
		{"partial", []importCarRow{valid, invalid}, http.StatusMultiStatus, 1},
		{"rejected", []importCarRow{invalid}, http.StatusMultiStatus, 0},
		{"wrong_header", nil, http.StatusBadRequest, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e, db, uploadDir, cleanup := testutil.SetupTestAppWithUploads(t)
			t.Cleanup(cleanup)
			testutil.CleanDB(t, db)
			td := testutil.SeedTestData(t, db)
			admin := testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID)
			uaID := seedCarsFieldsTemplate(t, db, "import_transient", 6)
			seedRussianPlateFormat(t, db, true)

			// Старые файлы не удаляются и не перезаписываются при новом разборе.
			legacy := filepath.Join(uploadDir, "imports", "previous.xlsx")
			require.NoError(t, os.MkdirAll(filepath.Dir(legacy), 0o700))
			require.NoError(t, os.WriteFile(legacy, []byte("previous"), 0o600))
			paths := func() []string {
				var names []string
				require.NoError(t, filepath.WalkDir(uploadDir, func(path string, _ os.DirEntry, err error) error {
					names = append(names, path)
					return err
				}))
				return names
			}
			before := paths()

			// В тестовом приложении нет глобального BodyAdmission. Подключаем
			// штатную очистку и заставляем multipart использовать временный файл.
			var temporary string
			e.Use(middleware.BodyAdmission())
			e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
				return func(c *echo.Context) error {
					req := c.Request()
					require.NoError(t, req.ParseMultipartForm(1))
					form := req.MultipartForm
					t.Cleanup(func() { require.NoError(t, form.RemoveAll()) })
					require.Len(t, form.File["file"], 1)
					f, err := form.File["file"][0].Open()
					require.NoError(t, err)
					disk, ok := f.(*os.File)
					require.NoError(t, f.Close())
					require.True(t, ok)
					temporary = disk.Name()
					return next(c)
				}
			})

			var data []byte
			if tc.rows == nil {
				data = buildImportUpload(t, 6, "B", "Другой заголовок", 1, 0)
			} else {
				data = buildCarsRowsUpload(t, 6, tc.rows)
			}
			rec := postImportFile(t, e, uaID, "source-marker.xlsx", data, admin)
			require.Equal(t, tc.status, rec.Code, rec.Body.String())
			require.NotEmpty(t, temporary)
			_, err := os.Stat(temporary)
			require.ErrorIs(t, err, os.ErrNotExist)
			require.Equal(t, before, paths())
			previous, err := os.ReadFile(legacy)
			require.NoError(t, err)
			require.Equal(t, "previous", string(previous))

			var events []models.AuditLog
			require.NoError(t, db.Where("entity_type = ? AND entity_id = ? AND action = ?",
				models.AuditEntityUniqueAttachment, uaID, models.UniqueAttachmentActionListImported).Find(&events).Error)
			if tc.status == http.StatusBadRequest {
				require.Empty(t, events)
				return
			}
			result := testutil.ParseResponse[services.ImportListResult](t, rec)
			want := services.ImportListSummary{Read: len(tc.rows), Accepted: tc.accepted, Rejected: len(tc.rows) - tc.accepted}
			require.Equal(t, want, result.Summary)
			require.Len(t, events, 1)
			require.NotNil(t, events[0].ActorUserID)
			require.JSONEq(t, fmt.Sprintf(`{"read":%d,"accepted":%d,"rejected":%d}`,
				want.Read, want.Accepted, want.Rejected), string(events[0].Details))
		})
	}
}
