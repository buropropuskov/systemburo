package handlers_test

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

func TestBlankGenerate_SavedDocumentRevisions(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	t.Cleanup(cleanup)
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)

	sender := models.User{
		Username: "blank_revision_fixture", Password: "x", TypeID: secUserTypeIDByCode(t, db, "user"),
		OrganizationID: secPtrInt(td.OrgID),
	}
	require.NoError(t, db.Create(&sender).Error)
	name := "Учебный бланк"
	kind := models.UniqueAttachment{Name: &name, AttachmentType: "people", IsActive: true}
	require.NoError(t, db.Create(&kind).Error)
	templatePath := filepath.Join(t.TempDir(), "blank.xlsx")
	templateFile := excelize.NewFile()
	templateSheet := templateFile.GetSheetName(0)
	require.NoError(t, templateFile.SetCellValue(templateSheet, "A2", "Редакция при подаче"))
	require.NoError(t, templateFile.SetCellValue(templateSheet, "B9", "Редакция документа"))
	require.NoError(t, templateFile.SaveAs(templatePath))
	require.NoError(t, templateFile.Close())
	tpl := models.AttachmentTemplate{
		UniqueAttachmentID: kind.ID, IsActive: true, FilePath: templatePath, OriginalFileName: "blank.xlsx",
		ListStartRow: 10, ListEndRow: 14, MaxListRows: 5,
	}
	require.NoError(t, db.Create(&tpl).Error)
	require.NoError(t, db.Create(&[]models.AttachmentTemplateMapping{
		{TemplateID: tpl.ID, CellRef: "B2", FieldPath: "application.pd_document_revision"},
		{TemplateID: tpl.ID, CellRef: "A10", FieldPath: "employee.last_name", IsListField: true},
		{TemplateID: tpl.ID, CellRef: "B10", FieldPath: "employee.pd_document_revision", IsListField: true},
	}).Error)

	eventTime := time.Date(2026, 11, 30, 10, 0, 0, 0, time.UTC)
	newAttachment := func(number string) (int, int) {
		app := models.Application{
			ApplicationNumber: &number, OrganizationID: td.OrgID, SenderUserID: sender.ID, SendingDatetime: &eventTime,
		}
		require.NoError(t, db.Create(&app).Error)
		attachment := models.Attachment{ApplicationID: &app.ID, UniqueAttachmentID: &kind.ID, AttachmentType: "people"}
		require.NoError(t, db.Create(&attachment).Error)
		return app.ID, attachment.ID
	}
	newEmployee := func(attachmentID int, lastName string, supplementID *int) int {
		row := models.Employee{AttachmentID: &attachmentID, LastName: &lastName, SupplementID: supplementID}
		require.NoError(t, db.Create(&row).Error)
		return row.ID
	}
	newConfirmation := func(appID, version, employeeID int, supplementID *int) {
		hash := strings.Repeat(string(rune('a'+version-22)), 64)
		require.NoError(t, db.Create(&models.ApplicationConfirmationDocument{
			Version: version, Hash: hash, Text: "Учебный текст",
		}).Error)
		require.NoError(t, db.Create(&models.ApplicationConfirmation{
			ApplicationID: appID, SupplementID: supplementID, ActorUserID: &sender.ID, ConfirmedAt: eventTime,
			DocumentVersion: version, DocumentHash: hash, Rows: []models.ApplicationConfirmedRow{{Kind: "employee", ID: employeeID}},
		}).Error)
	}
	blank := func(appID, attachmentID int, cells ...string) []string {
		reader, _, err := services.NewAttachmentBlankService(db).
			GenerateBlank(t.Context(), appID, attachmentID, services.BlankOptions{})
		require.NoError(t, err)
		file, err := excelize.OpenReader(reader)
		require.NoError(t, err)
		defer func() { require.NoError(t, file.Close()) }()
		values := make([]string, 0, len(cells))
		for _, cell := range cells {
			value, err := file.GetCellValue(file.GetSheetName(0), cell)
			require.NoError(t, err)
			values = append(values, value)
		}
		return values
	}

	appID, attachmentID := newAttachment("20261130/101")
	newSupplement := func(number int, status string) int {
		supplement := models.ApplicationSupplement{
			ApplicationID: appID, Number: number, Status: status, CreatedByUserID: sender.ID,
		}
		require.NoError(t, db.Create(&supplement).Error)
		return supplement.ID
	}
	newConfirmation(appID, 22, newEmployee(attachmentID, "Исходный", nil), nil)
	acceptedID := newSupplement(1, models.SupplementAccepted)
	newConfirmation(appID, 24, newEmployee(attachmentID, "Дополненный", &acceptedID), &acceptedID)
	newEmployee(attachmentID, "Без снимка", nil)
	pendingID := newSupplement(2, models.SupplementPending)
	newConfirmation(appID, 25, newEmployee(attachmentID, "Ожидающий", &pendingID), &pendingID)

	const missing = "Редакция не зафиксирована"
	require.Equal(t, []string{"Редакция ПД при подаче: № 22", "Исходный", "№ 22", "Дополненный", "№ 24", "Без снимка", missing, "", ""},
		blank(appID, attachmentID, "B2", "A10", "B10", "A11", "B11", "A12", "B12", "A13", "B13"))

	oldAppID, oldAttachmentID := newAttachment("20261130/102")
	newEmployee(oldAttachmentID, "Архивный", nil)
	require.Equal(t, []string{"Редакция ПД при подаче не зафиксирована", missing}, blank(oldAppID, oldAttachmentID, "B2", "B10"))
}
