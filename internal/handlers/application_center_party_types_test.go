package handlers_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

func TestApplicationCenterPartyTypes(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	admin := testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID)
	makeApprover(t, db, "testadmin")
	grantExport(t, db, "testadmin")
	auth := testutil.AuthHeader(admin)
	var renter, bureau models.UserType
	require.NoError(t, db.Where("code = ?", "renter").First(&renter).Error)
	require.NoError(t, db.Where("code = ?", "buropropuskov").First(&bureau).Error)
	custom := createOwnUserType(t, db)
	sender := func(kind models.UserType) int {
		t.Helper()
		u := models.User{Username: fmt.Sprintf("type_sender_%d", kind.ID), TypeID: kind.ID, OrganizationID: &td.OrgID}
		require.NoError(t, db.Create(&u).Error)
		return u.ID
	}
	a, b, c := sender(renter), sender(custom), sender(bureau)
	tenant, contractor, department := models.OrgTypeTenant, models.OrgTypeContractor, models.OrgTypeDepartment
	org := models.Organization{Name: "Центр А", Type: &tenant}
	other := models.Organization{Name: "Центр Б", Type: &department}
	unknown := models.Organization{Name: "Центр В"}
	company := models.Company{Name: "Центр Г", Type: &contractor}
	for _, entry := range []any{&org, &other, &unknown, &company} {
		require.NoError(t, db.Create(entry).Error)
	}
	kind := seedUniqueAttachment(t, db, "items", "party_types", "Ввоз")
	seed := func(number string, owner, orgID int, companyID *int) int {
		t.Helper()
		id := seedAttachableApp(t, db, orgID, owner, number, "Согласование", models.StatusInWork)
		if companyID != nil {
			require.NoError(t, db.Model(&models.Application{}).Where("id = ?", id).Update("company_id", *companyID).Error)
		}
		att := models.Attachment{ApplicationID: &id, AttachmentType: "items", UniqueAttachmentID: &kind}
		require.NoError(t, db.Create(&att).Error)
		return att.ID
	}
	first := seed("T-ORG", a, org.ID, &company.ID)
	second := seed("T-COMPANY", b, other.ID, &company.ID)
	seed("T-PARTY", c, org.ID, nil)
	seed("T-SENDER", a, other.ID, nil)
	seed("T-REVIEW", b, unknown.ID, nil)
	seed("T-OUT", c, other.ID, nil)

	const path = "/applications/export/selection?"
	party := "party_types=" + url.QueryEscape("Арендатор,Подрядчик,Арендатор")
	kinds := fmt.Sprintf("sender_type_ids=%d,%d,%d", renter.ID, custom.ID, renter.ID)
	pair := party + "&" + kinds
	type preview struct {
		Rows     []services.ApplicationSelectionRow `json:"rows"`
		Revision string                             `json:"revision"`
	}
	// В ожидаемых номерах знак вопроса отмечает строки для ручной проверки.
	check := func(t *testing.T, query string, want ...string) preview {
		t.Helper()
		list := testutil.GET(t, e, "/applications?per_page=20&"+query, auth)
		require.Equal(t, http.StatusOK, list.Code, list.Body.String())
		apps := testutil.ParseResponse[[]struct {
			Number  string                             `json:"application_number"`
			Matches []services.ApplicationSelectionRow `json:"matching_attachments"`
		}](t, list)
		var matches []services.ApplicationSelectionRow
		for _, app := range apps {
			require.Len(t, app.Matches, 1)
			require.Equal(t, app.Number, app.Matches[0].ApplicationNumber)
			matches = append(matches, app.Matches...)
		}
		rec := testutil.GET(t, e, path+query, auth)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		data := testutil.ParseResponse[preview](t, rec)
		require.ElementsMatch(t, data.Rows, matches, query)
		var got []string
		for _, row := range data.Rows {
			number := row.ApplicationNumber
			require.Equal(t, row.Review, row.ReviewReason != "")
			if row.Review {
				number += "?"
			}
			got = append(got, number)
		}
		require.ElementsMatch(t, want, got, query)
		return data
	}
	t.Run("варианты внутри условия и между условиями", func(t *testing.T) {
		check(t, party, "T-ORG", "T-COMPANY", "T-PARTY", "T-REVIEW?")
		check(t, kinds, "T-ORG", "T-COMPANY", "T-SENDER", "T-REVIEW")
		check(t, pair+"&tenant_logic=both", "T-ORG", "T-COMPANY", "T-REVIEW?")
		check(t, pair+"&tenant_logic=either", "T-ORG", "T-COMPANY", "T-PARTY", "T-SENDER", "T-REVIEW")
		check(t, party+"&sender_kind=bureau", "T-PARTY")
		check(t, "tenant_party=renter&"+kinds, "T-ORG", "T-REVIEW?")
	})
	t.Run("некорректные значения", func(t *testing.T) {
		for _, query := range []string{
			party + "&tenant_party=renter", kinds + "&sender_kind=bureau",
			party + ",other", kinds + ",2147483647", "party_types=", "sender_type_ids=0",
			kinds + ",", party + "&" + party, kinds + "&" + kinds, party + "&tenant_logic=either",
		} {
			require.Equal(t, http.StatusBadRequest, testutil.GET(t, e, "/applications?"+query, auth).Code, query)
		}
	})
	t.Run("права до сверки справочника", func(t *testing.T) {
		for i, key := range []string{services.KeyPageAdminDirectories, services.KeyPageAdminUsers} {
			name := fmt.Sprintf("center_single_%d", i)
			token := testutil.RegisterAndLoginWithoutRole(t, e, name, uniq("temporary"), td.OrgID, td.CompanyID)
			grantPermission(t, db, name, key)
			grantExport(t, db, name)
			headers := testutil.AuthHeader(token)
			for _, query := range []string{pair, pair + ",2147483647"} {
				for _, endpoint := range []string{"/applications?", "/applications/export?", path} {
					require.Equal(t, http.StatusForbidden, testutil.GET(t, e, endpoint+query+"&tenant_logic=either", headers).Code, key)
				}
			}
		}
	})
	t.Run("реестр и статистика без повторов", func(t *testing.T) {
		data := check(t, pair, "T-ORG", "T-COMPANY", "T-REVIEW?")
		registry := exportRegistry(t, e, admin, pair)
		var numbers []string
		for line := range strings.SplitSeq(registry, "\n") {
			if strings.HasPrefix(line, "T-") {
				number, _, _ := strings.Cut(line, "|")
				numbers = append(numbers, number)
			}
		}
		require.ElementsMatch(t, []string{"T-ORG", "T-COMPANY", "T-REVIEW"}, numbers)
		body, err := json.Marshal(map[string]any{"attachment_ids": []int{first, second}, "revision": data.Revision, "with_stats": true})
		require.NoError(t, err)
		rec := testutil.POST(t, e, path+pair, string(body), auth)
		require.Equal(t, http.StatusOK, rec.Code)
		book, err := excelize.OpenReader(bytes.NewReader(rec.Body.Bytes()))
		require.NoError(t, err)
		defer func() { _ = book.Close() }()
		stats, err := book.GetRows("Статистика")
		require.NoError(t, err)
		require.Len(t, stats, 6)
		require.ElementsMatch(t, [][]string{{org.Name, "1", "1", "1"}, {company.Name, "1", "1", "1"}}, stats[3:5])
		require.Equal(t, []string{"Всего", "2", "2", "2"}, stats[5])
		// Меняется только неотмеченная строка. Устаревший выбор всё равно нельзя выгрузить.
		require.NoError(t, db.Model(&unknown).Update("type", department).Error)
		require.Equal(t, http.StatusConflict, testutil.POST(t, e, path+pair, string(body), auth).Code)
	})
}
