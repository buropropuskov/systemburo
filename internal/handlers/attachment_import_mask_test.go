package handlers_test

import (
	"net/http"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestAttachmentImportDocumentMask(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	t.Cleanup(cleanup)
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	admin := testutil.RegisterAdmin(t, e, td.OrgID, 0)
	uaID := seedPeopleFieldsTemplate(t, db, "masked_documents", 6)
	cit := models.Citizenship{Name: "Тестовое", IsActive: true}
	require.NoError(t, db.Create(&cit).Error)
	person := importPersonRow{
		last: "Первый", first: "Сотрудник", middle: "Учебный", citizenship: cit.Name,
		passport: " — ", patent: "—", permission: "—", position: "Тест",
	}
	other := person
	other.last = "Второй"
	upload := func(t *testing.T, status int, rows ...importPersonRow) []services.ImportRowResult {
		t.Helper()
		rec := postImportFile(t, e, uaID, "list.xlsx", buildPeopleRowsUpload(t, 6, rows), admin)
		require.Equal(t, status, rec.Code)
		result := testutil.ParseResponse[services.ImportListResult](t, rec)
		require.Len(t, result.Rows, len(rows))
		return result.Rows
	}

	t.Run("маска не заменяет обязательные документы", func(t *testing.T) {
		required := models.Citizenship{Name: "С разрешением", IsActive: true, PatentRequired: true}
		require.NoError(t, db.Create(&required).Error)
		row := person
		row.citizenship = required.Name
		rows := upload(t, http.StatusMultiStatus, row)
		require.Equal(t, "passport", errorByCode(t, rows[0].Errors, services.ImportErrFieldRequired).Field)
		errorByCode(t, rows[0].Errors, services.ImportErrPatentRequired)
	})

	t.Run("обязательный паспорт нужен обоим сотрудникам без ложного дубля", func(t *testing.T) {
		for _, row := range upload(t, http.StatusMultiStatus, person, other) {
			require.Len(t, row.Errors, 1)
			missing := errorByCode(t, row.Errors, services.ImportErrFieldRequired)
			require.Equal(t, "passport", missing.Field)
			require.False(t, missing.Fixable)
		}
	})

	require.NoError(t, db.Create(&models.AttachmentFieldConfig{
		UniqueAttachmentID: uaID, FieldKey: "passport", Visible: true, Required: false,
	}).Error)
	t.Run("разные сотрудники с прочерками проходят без номеров документов", func(t *testing.T) {
		for _, row := range upload(t, http.StatusOK, person, other) {
			require.Empty(t, row.Errors)
			require.NotNil(t, row.Employee)
			require.Empty(t, row.Employee.PassportSeriesNumber)
			require.Nil(t, row.Employee.PatentNumber)
			require.Nil(t, row.Employee.OtherPermission)
		}
	})

	t.Run("одинаковое ФИО без паспорта остаётся дублем", func(t *testing.T) {
		withNumber := person
		withNumber.passport = "ТЕСТ-1"
		for _, pair := range [][]importPersonRow{{person, person}, {person, withNumber}, {withNumber, person}} {
			rows := upload(t, http.StatusMultiStatus, pair...)
			dup := errorByCode(t, rows[1].Errors, services.ImportErrDuplicateInFile)
			require.Contains(t, dup.Text, "ФИО")
		}
	})

	t.Run("маски нет в других полях, дефис и короткое тире сохраняются", func(t *testing.T) {
		a := person
		a.position, a.passport, a.patent, a.permission = "—", "-", "–", "ТЕСТ—2"
		emp := upload(t, http.StatusOK, a)[0].Employee
		require.Equal(t, a.position, emp.Position)
		require.Equal(t, a.passport, emp.PassportSeriesNumber)
		require.Equal(t, &a.patent, emp.PatentNumber)
		require.Equal(t, &a.permission, emp.OtherPermission)
	})

	t.Run("прочерк внутри номера не удаляется, одинаковые номера остаются дублем", func(t *testing.T) {
		a, b := person, other
		a.passport, b.passport = "ТЕСТ—1", "ТЕСТ—1"
		rows := upload(t, http.StatusMultiStatus, a, b)
		require.Equal(t, a.passport, rows[0].Employee.PassportSeriesNumber)
		dup := errorByCode(t, rows[1].Errors, services.ImportErrDuplicateInFile)
		require.Contains(t, dup.Text, "паспорт")
	})
}
