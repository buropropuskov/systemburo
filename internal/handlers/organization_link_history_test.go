package handlers_test

import (
	"errors"
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// Сбой касается только первой записи нужного действия у одной организации.
func failOrganizationLinkHistory(t *testing.T, db *gorm.DB, id int, action string) *atomic.Int32 {
	t.Helper()
	var calls atomic.Int32
	name := "test:organization_link_history:" + t.Name()
	require.NoError(t, db.Callback().Create().Before("gorm:create").Register(name, func(tx *gorm.DB) {
		row, ok := tx.Statement.Dest.(*models.AuditLog)
		if !ok || row == nil || row.EntityType != models.AuditEntityOrganization || row.EntityID == nil ||
			*row.EntityID != id || row.Action != action {
			return
		}
		if calls.Add(1) == 1 {
			tx.AddError(errors.New("organization history write failed"))
		}
	}))
	t.Cleanup(func() { require.NoError(t, db.Callback().Create().Remove(name)) })
	return &calls
}

func TestOrganizations_LinkHistoryRollback(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	h := testutil.AuthHeader(testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID))

	create := func(t *testing.T, path, body string) int {
		t.Helper()
		rec := testutil.POST(t, e, path, body, h)
		require.Equal(t, http.StatusOK, rec.Code)
		return testutil.ParseResponse[struct{ ID int }](t, rec).ID
	}
	oldPlace := create(t, "/unload-places", `{"name":"Место до","description":"d","status":"active"}`)
	newPlace := create(t, "/unload-places", `{"name":"Место после","description":"d","status":"active"}`)
	oldTable := seedCarsTable(t, db, "link_old", "Таблица до")
	newTable := seedCarsTable(t, db, "link_new", "Таблица после")
	for _, name := range []string{"linkprimary", "linkreviewer"} {
		testutil.RegisterUser(t, e, name, t.Name(), 1, td.OrgID, td.CompanyID)
	}
	primary := getUserID(t, db, "linkprimary")
	reviewer := getUserID(t, db, "linkreviewer")

	type link struct {
		ID               int
		IsPrimary        bool
		RequiredApproval bool
	}
	for _, tc := range []struct {
		path, action     string
		table, columns   string
		initial, changed string
		before, after    []link
	}{
		{
			"unload-places", models.OrganizationActionUnloadPlacesChanged,
			"organization_unload_places", "unload_place_id AS id",
			fmt.Sprintf(`"unload_place_ids":[%d]`, oldPlace), fmt.Sprintf(`"unload_place_ids":[%d]`, newPlace),
			[]link{{ID: oldPlace}}, []link{{ID: newPlace}},
		},
		{
			"tables", models.OrganizationActionTablesChanged,
			"organization_tables", "table_id AS id",
			fmt.Sprintf(`"table_ids":[%d]`, oldTable), fmt.Sprintf(`"table_ids":[%d]`, newTable),
			[]link{{ID: oldTable}}, []link{{ID: newTable}},
		},
		{
			"users", models.OrganizationActionResponsiblesChanged,
			"organization_users", "user_id AS id, is_primary, required_approval",
			`"users":[{"username":"linkprimary","is_primary":true},{"username":"linkreviewer","required_approval":true}]`,
			`"users":[{"username":"linkreviewer","required_approval":false}]`,
			[]link{{ID: primary, IsPrimary: true}, {ID: reviewer, RequiredApproval: true}}, []link{{ID: reviewer}},
		},
	} {
		t.Run(tc.path, func(t *testing.T) {
			check := func(t *testing.T, org int, want []link, events int64) {
				t.Helper()
				var links []link
				require.NoError(t, db.Table(tc.table).Select(tc.columns).Where("organization_id = ?", org).Scan(&links).Error)
				require.ElementsMatch(t, want, links)
				var count int64
				require.NoError(t, db.Model(&models.AuditLog{}).
					Where("entity_type = ? AND entity_id = ? AND action = ?", models.AuditEntityOrganization, org, tc.action).
					Count(&count).Error)
				require.Equal(t, events, count)
			}
			seed := func(t *testing.T, name string) int {
				t.Helper()
				org := create(t, "/organizations", fmt.Sprintf(`{"name":%q,"type":"Организация"}`, name+" "+tc.path))
				path := fmt.Sprintf("/organizations/%d/%s", org, tc.path)
				require.Equal(t, http.StatusOK, testutil.PUT(t, e, path, "{"+tc.initial+"}", h).Code)
				check(t, org, tc.before, 1)
				return org
			}

			t.Run("single", func(t *testing.T) {
				org := seed(t, "Одиночная")
				calls := failOrganizationLinkHistory(t, db, org, tc.action)
				path := fmt.Sprintf("/organizations/%d/%s", org, tc.path)
				rec := testutil.PUT(t, e, path, "{"+tc.changed+"}", h)
				require.EqualValues(t, 1, calls.Load())
				require.Equal(t, http.StatusInternalServerError, rec.Code)
				check(t, org, tc.before, 1)
			})

			target := seed(t, "Основная")
			control := seed(t, "Контрольная")
			require.NotEqual(t, target, control)
			// Повтор прежнего состава не создаёт второе событие.
			path := fmt.Sprintf("/organizations/%d/%s", target, tc.path)
			require.Equal(t, http.StatusOK, testutil.PUT(t, e, path, "{"+tc.initial+"}", h).Code)
			check(t, target, tc.before, 1)

			calls := failOrganizationLinkHistory(t, db, target, tc.action)
			body := fmt.Sprintf(`{"ids":[%d,%d],"mode":"replace",%s}`, target, control, tc.changed)
			rec := testutil.POST(t, e, "/organizations/bulk/"+tc.path, body, h)
			require.EqualValues(t, 1, calls.Load())
			require.Equal(t, http.StatusMultiStatus, rec.Code)
			result := testutil.ParseResponse[services.BulkOpResult](t, rec)
			require.Equal(t, 1, result.SuccessCount)
			require.Equal(t, 1, result.ErrorCount)
			require.Len(t, result.Errors, 1)
			require.Equal(t, target, result.Errors[0].ID)
			require.NotEmpty(t, result.Errors[0].Error)
			check(t, target, tc.before, 1)
			check(t, control, tc.after, 2)
		})
	}
}
