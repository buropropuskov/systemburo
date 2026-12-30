package handlers_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestApplicationTenantSelection(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	admin := testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID)
	makeApprover(t, db, "testadmin")
	grantExport(t, db, "testadmin")
	plain := testutil.RegisterAndLogin(t, e, "party_plain", "password123", 1, td.OrgID, td.CompanyID)
	plainID := userIDByName(t, db, "party_plain")

	// У отправителей одинаковые реквизиты профиля и нет прав администратора.
	// Тип учётной записи определяем по коду справочника, а не по номеру роли.
	sender := func(code string) int {
		t.Helper()
		var kind models.UserType
		require.NoError(t, db.Where("code = ?", code).First(&kind).Error)
		user := models.User{
			Username: "party_" + code, TypeID: kind.ID,
			OrganizationID: &td.OrgID, CompanyID: &td.CompanyID,
		}
		require.NoError(t, db.Create(&user).Error)
		return user.ID
	}
	renter, bureau := sender("renter"), sender("buropropuskov")

	tenant, contractor := models.OrgTypeTenant, models.OrgTypeContractor
	org := models.Organization{Name: "Тестовый арендатор", Type: &tenant}
	other := models.Organization{Name: "Тестовый подрядчик", Type: &contractor}
	unknown := models.Organization{Name: "Тип не указан"}
	company := models.Company{Name: "Прежний арендатор", Type: &tenant}
	require.NoError(t, db.Create(&org).Error)
	require.NoError(t, db.Create(&other).Error)
	require.NoError(t, db.Create(&unknown).Error)
	require.NoError(t, db.Create(&company).Error)

	active := seedUniqueAttachment(t, db, "items", "party_in", "Ввоз")
	archived := seedUniqueAttachment(t, db, "items", "party_old", "Прежний ввоз")
	seed := func(number string, senderID, orgID int, companyID *int, kind int) {
		t.Helper()
		status := models.StatusInWork
		app := models.Application{
			ApplicationNumber: &number, SenderUserID: senderID,
			OrganizationID: orgID, CompanyID: companyID, Status: &status,
		}
		require.NoError(t, db.Create(&app).Error)
		require.NoError(t, db.Create(&models.Attachment{
			ApplicationID: &app.ID, AttachmentType: "items", UniqueAttachmentID: &kind,
		}).Error)
	}
	seed("BOTH", renter, org.ID, nil, active)
	seed("BUREAU", bureau, org.ID, nil, active)
	seed("SENDER", renter, other.ID, nil, active)
	seed("UNKNOWN", renter, unknown.ID, nil, active)
	seed("COMPANY", plainID, other.ID, &company.ID, archived)
	seed("OTHER", bureau, other.ID, nil, active)

	// В архив перенесли справочные записи, сама заявка остаётся в работе.
	require.NoError(t, db.Model(&company).Update("is_active", false).Error)
	require.NoError(t, db.Model(&models.UniqueAttachment{}).Where("id = ?", archived).Update("is_active", false).Error)

	const path = "/applications/export/selection?"
	const party = "tenant_party=renter"
	const byRenter = "sender_kind=renter"
	const byBureau = "sender_kind=bureau"
	const renterPair = party + "&" + byRenter
	const bureauPair = party + "&" + byBureau
	check := func(t *testing.T, query string, certain, review []string) {
		t.Helper()
		rec := testutil.GET(t, e, path+query, testutil.AuthHeader(admin))
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		data := testutil.ParseResponse[struct {
			Rows []struct {
				Number string `json:"application_number"`
				Review bool   `json:"review"`
				Reason string `json:"review_reason"`
			} `json:"rows"`
		}](t, rec)
		var matched, pending []string
		for _, row := range data.Rows {
			if row.Review {
				require.NotEmpty(t, strings.TrimSpace(row.Reason), row.Number)
				pending = append(pending, row.Number)
			} else {
				require.Empty(t, row.Reason, row.Number)
				matched = append(matched, row.Number)
			}
		}
		require.ElementsMatch(t, certain, matched, query)
		require.ElementsMatch(t, review, pending, query)
	}

	pending := []string{"UNKNOWN"}
	t.Run("party_and_sender", func(t *testing.T) {
		check(t, party, []string{"BOTH", "BUREAU", "COMPANY"}, pending)
		check(t, byRenter, []string{"BOTH", "SENDER", "UNKNOWN"}, nil)
		check(t, byBureau, []string{"BUREAU", "OTHER"}, nil)
	})
	t.Run("both", func(t *testing.T) {
		check(t, renterPair+"&tenant_logic=both", []string{"BOTH"}, pending)
		check(t, bureauPair+"&tenant_logic=both", []string{"BUREAU"}, nil)
	})
	t.Run("either", func(t *testing.T) {
		check(t, renterPair+"&tenant_logic=either", []string{"BOTH", "BUREAU", "SENDER", "UNKNOWN", "COMPANY"}, nil)
		check(t, bureauPair+"&tenant_logic=either", []string{"BOTH", "BUREAU", "COMPANY", "OTHER"}, pending)
	})
	t.Run("archived_directory_entries", func(t *testing.T) {
		check(t, fmt.Sprintf("%s&attachment_type_ids=%d", party, archived), []string{"COMPANY"}, nil)
	})
	t.Run("without_export_permission", func(t *testing.T) {
		rec := testutil.GET(t, e, path+party, testutil.AuthHeader(plain))
		require.Equal(t, http.StatusForbidden, rec.Code)
	})
	t.Run("current_directory_type", func(t *testing.T) {
		require.NoError(t, db.Model(&unknown).Update("type", tenant).Error)
		check(t, party, []string{"BOTH", "BUREAU", "COMPANY", "UNKNOWN"}, nil)
	})
}
