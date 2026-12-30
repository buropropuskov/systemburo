package handlers_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestApplicationCenterSelection(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)

	for _, name := range []string{"selection_owner", "selection_viewer"} {
		testutil.RegisterUser(t, e, name, "password123", 1, td.OrgID, td.CompanyID)
		grantExport(t, db, name)
	}
	owner, _ := testutil.LoginUser(t, e, "selection_owner", "password123")
	viewer, _ := testutil.LoginUser(t, e, "selection_viewer", "password123")
	ownerID := userIDByName(t, db, "selection_owner")
	viewerID := userIDByName(t, db, "selection_viewer")

	// Оба направления относятся к items. Два ввоза не заменяют вывоз в режиме «все».
	in := seedUniqueAttachment(t, db, "items", "selection_in", "Ввоз")
	out := seedUniqueAttachment(t, db, "items", "selection_out", "Вывоз")
	manual := seedUniqueAttachment(t, db, "items", "selection_manual", "Ручное вложение")
	seed := func(number string) int {
		return seedAttachableApp(t, db, td.OrgID, ownerID, number, "Согласование", "В работе")
	}
	mixed, onlyIn, onlyOut := seed("SEL-MIX"), seed("SEL-IN"), seed("SEL-OUT")
	seed("SEL-EMPTY")
	attach := func(app, kind int, date string, roof, parking bool) int {
		att := models.Attachment{
			ApplicationID: &app, AttachmentType: "items", UniqueAttachmentID: &kind,
			EntryDateFrom: &date, EntryDateTo: &date, RoofAccess: roof, FreeParking: parking,
		}
		require.NoError(t, db.Create(&att).Error)
		return att.ID
	}
	visible := attach(mixed, in, "2099-01-02", false, false)
	attach(mixed, in, "2099-01-03", false, false)
	attach(mixed, out, "2099-01-01", true, false)
	attach(onlyIn, in, "2099-02-01", false, true)
	attach(onlyIn, in, "2099-02-02", false, false)
	attach(onlyOut, out, "2099-03-01", false, false)
	require.NoError(t, db.Create(&models.Attachment{
		AttachmentType: "items", UniqueAttachmentID: &manual, IsManual: true, RoofAccess: true,
	}).Error)
	require.NoError(t, db.Create(&models.ApplicationViewer{ApplicationID: mixed, UserID: viewerID}).Error)
	require.NoError(t, db.Create(&models.ForwardAttachment{
		ApplicationID: mixed, RecipientUserID: viewerID, AttachmentID: visible, CreatedBy: &ownerID,
	}).Error)

	// Сверяем номера и количество строк, чтобы повтор одного вложения не удвоил заявку.
	type listRow struct {
		Number string `json:"application_number"`
	}
	check := func(t *testing.T, token, query string, want ...string) string {
		t.Helper()
		for _, path := range []string{"/applications?", "/applications?per_page=20&"} {
			rec := testutil.GET(t, e, path+query, testutil.AuthHeader(token))
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var body struct {
				Success bool                   `json:"success"`
				Data    []listRow              `json:"data"`
				Meta    *models.PaginationMeta `json:"meta"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			require.True(t, body.Success)
			got := make([]string, 0, len(body.Data))
			for _, row := range body.Data {
				got = append(got, row.Number)
			}
			require.ElementsMatch(t, want, got, path+query)
			if strings.Contains(path, "per_page") {
				require.NotNil(t, body.Meta)
				require.EqualValues(t, len(want), body.Meta.Total, path+query)
			}
		}

		sheet := exportRegistry(t, e, token, query)
		require.Contains(t, sheet, fmt.Sprintf("заявок: %d", len(want)))
		var exported []string
		for row := range strings.SplitSeq(sheet, "\n") {
			if strings.HasPrefix(row, "SEL-") {
				number, _, _ := strings.Cut(row, "|")
				exported = append(exported, number)
			}
		}
		require.ElementsMatch(t, want, exported, "реестр "+query)
		return sheet
	}

	inQuery := fmt.Sprintf("attachment_type_ids=%d", in)
	outQuery := fmt.Sprintf("attachment_type_ids=%d", out)
	both := fmt.Sprintf("attachment_type_ids=%d,%d", in, out)
	t.Run("types", func(t *testing.T) {
		check(t, owner, "", "SEL-MIX", "SEL-IN", "SEL-OUT", "SEL-EMPTY")
		check(t, owner, both, "SEL-MIX", "SEL-IN", "SEL-OUT")
		check(t, owner, both+"&attachment_match=any", "SEL-MIX", "SEL-IN", "SEL-OUT")
		check(t, owner, both+"&attachment_match=all", "SEL-MIX")
		check(t, owner, outQuery, "SEL-MIX", "SEL-OUT")
		check(t, owner, fmt.Sprintf("attachment_type_ids=%d", manual))
		sheet := check(t, owner, inQuery, "SEL-MIX", "SEL-IN")
		require.Contains(t, sheet, "01.01.2099", "в реестре целой заявки срок включает и вывоз")
	})
	t.Run("tags", func(t *testing.T) {
		check(t, owner, "tags=roof", "SEL-MIX")
		check(t, owner, "tags=parking", "SEL-IN")
		check(t, owner, "tags=roof,parking", "SEL-MIX", "SEL-IN")
		check(t, owner, outQuery+"&tags=roof,parking", "SEL-MIX")
	})
	t.Run("forwarded", func(t *testing.T) {
		sheet := check(t, viewer, inQuery, "SEL-MIX")
		require.Contains(t, sheet, "02.01.2099")
		require.NotContains(t, sheet, "01.01.2099")
		check(t, viewer, outQuery)
		check(t, viewer, both+"&attachment_match=all")
		check(t, viewer, "tags=roof,parking")
	})
	t.Run("invalid", func(t *testing.T) {
		for _, query := range []string{
			inQuery + ",bad",
			"attachment_type_ids=0",
			both + "&attachment_match=other",
			"tags=roof,unknown",
		} {
			for _, path := range []string{"/applications?", "/applications?per_page=20&", "/applications/export?"} {
				rec := testutil.GET(t, e, path+query, testutil.AuthHeader(owner))
				require.Equal(t, http.StatusBadRequest, rec.Code, path+query)
			}
		}
	})
	t.Run("similar_plate_requires_review", func(t *testing.T) {
		kind := seedUniqueAttachment(t, db, "cars", "selection_cars", "Автомобили")
		addCar := func(number, plate string) int {
			t.Helper()
			app := seed(number)
			att := models.Attachment{ApplicationID: &app, AttachmentType: "cars", UniqueAttachmentID: &kind}
			require.NoError(t, db.Create(&att).Error)
			require.NoError(t, db.Create(&models.Car{AttachmentID: att.ID, CarNumber: &plate}).Error)
			return att.ID
		}
		// В номерах заявок нет «002», совпадение даёт только номер машины.
		exact := addCar("20261111/571", "В 002 ВВ 799")
		near := addCar("20261111/572", "В 003 ВВ 799")
		path := fmt.Sprintf("/applications/export/selection?search_query=002&attachment_type_ids=%d", kind)
		rec := testutil.GET(t, e, path, testutil.AuthHeader(owner))
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		type match struct {
			ID     int    `json:"attachment_id"`
			Review bool   `json:"review"`
			Reason string `json:"review_reason"`
		}
		result := testutil.ParseResponse[struct {
			Rows []match `json:"rows"`
		}](t, rec)
		require.ElementsMatch(t, []match{
			{ID: exact},
			{ID: near, Review: true, Reason: "Похожий номер автомобиля"},
		}, result.Rows)
	})
}
