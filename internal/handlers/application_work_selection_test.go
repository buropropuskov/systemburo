package handlers_test

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestApplicationWorkSelection(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	for _, name := range []string{"work_sender", "work_reader"} {
		testutil.RegisterUser(t, e, name, "password123", 1, td.OrgID, td.CompanyID)
		grantExport(t, db, name)
	}
	sender, _ := testutil.LoginUser(t, e, "work_sender", "password123")
	reader, _ := testutil.LoginUser(t, e, "work_reader", "password123")
	senderID := userIDByName(t, db, "work_sender")
	readerID := userIDByName(t, db, "work_reader")

	field := func(kind int, label string) models.AttachmentCustomField {
		t.Helper()
		f := models.AttachmentCustomField{UniqueAttachmentID: kind, Label: label, IsActive: true}
		require.NoError(t, db.Create(&f).Error)
		return f
	}
	main := field(seedUniqueAttachment(t, db, "people", "work_main", "Работы"), "Наименование работ")
	other := field(seedUniqueAttachment(t, db, "people", "work_extra", "Другие работы"), "наименование работ по договору")
	note := field(main.UniqueAttachmentID, "Комментарий")
	seed := func(number string) int {
		return seedAttachableApp(t, db, td.OrgID, senderID, number, "Согласование", "В работе")
	}
	value := func(id, fieldID int, text string) {
		t.Helper()
		require.NoError(t, db.Create(&models.AttachmentCustomValue{
			AttachmentID: id, CustomFieldID: fieldID, Value: text,
		}).Error)
	}
	type row struct {
		Number string `json:"application_number"`
		ID     int    `json:"attachment_id"`
		Name   string `json:"work_name"`
		Review bool   `json:"review"`
		Reason string `json:"review_reason"`
	}
	attach := func(app int, f models.AttachmentCustomField, name string) int {
		t.Helper()
		att := models.Attachment{ApplicationID: &app, AttachmentType: "people", UniqueAttachmentID: &f.UniqueAttachmentID}
		require.NoError(t, db.Create(&att).Error)
		value(att.ID, f.ID, name)
		return att.ID
	}

	// Четыре совпадения и два кандидата на ручную проверку. Сохраняем исходный текст.
	want := []row{
		{Number: "20261218/006", Name: "Выход на крышу для чистки вентиляции"},
		{Number: "20261003/014", Name: "Замена жироуловителя на кухне"},
		{Number: "20260821/031", Name: "Доступ на кровлю для очистки вытяжки"},
		{Number: "20260712/008", Name: "Чистка жиро-уловителя"},
		{Number: "20260509/012", Name: "Очистка вентеляции над кухней", Review: true},
		{Number: "20260227/004", Name: "Осмотр кровли и ограждений", Review: true},
	}
	mixed := seed(want[0].Number)
	want[0].ID = attach(mixed, main, want[0].Name)
	second := seed(want[1].Number)
	want[1].ID = attach(second, other, want[1].Name)
	for i := 2; i < len(want); i++ {
		want[i].ID = attach(seed(want[i].Number), main, want[i].Name)
	}
	door := attach(mixed, other, "Замена дверей")
	paint := attach(seed("20260415/017"), main, "Покраска крыши")
	value(paint, note.ID, "Чистка вентиляции")
	// Старая и новая подпись поля остались в одном бланке.
	earlier := field(main.UniqueAttachmentID, "Наименование работ до уточнения")
	require.NoError(t, db.Model(&earlier).Update("sort_order", -1).Error)
	value(want[0].ID, earlier.ID, "Покраска стен")

	// В первой заявке переслали только двери. Вторая доступна целиком.
	for _, app := range []int{mixed, second} {
		require.NoError(t, db.Create(&models.ApplicationViewer{ApplicationID: app, UserID: readerID}).Error)
	}
	require.NoError(t, db.Create(&models.ForwardAttachment{
		ApplicationID: mixed, RecipientUserID: readerID, AttachmentID: door, CreatedBy: &senderID,
	}).Error)

	const query = "выход на крышу, чистка вентиляции, чистка или замена жироуловителя"
	check := func(t *testing.T, token, text string, kind int, expected []row) {
		t.Helper()
		params := url.Values{
			"work_query": {text},
			"work_mode":  {"any"},
		}
		if kind != 0 {
			params.Set("attachment_type_ids", strconv.Itoa(kind))
		}
		rec := testutil.GET(t, e, "/applications/export/selection?"+params.Encode(), testutil.AuthHeader(token))
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		data := testutil.ParseResponse[struct {
			Rows []row `json:"rows"`
		}](t, rec)
		for i, r := range data.Rows {
			if r.Review {
				require.NotEmpty(t, strings.TrimSpace(r.Reason), r.Number)
			} else {
				require.Empty(t, r.Reason, r.Number)
			}
			// Формулировка причины может меняться независимо от состава выборки.
			data.Rows[i].Reason = ""
		}
		require.ElementsMatch(t, expected, data.Rows)
	}

	t.Run("literal_semicolon", func(t *testing.T) {
		params := url.Values{"work_query": {"чистка;замена"}, "work_exact": {"true"}}
		rec := testutil.GET(t, e, "/applications/export/selection?"+params.Encode(), testutil.AuthHeader(sender))
		require.Equal(t, http.StatusOK, rec.Code)
		result := testutil.ParseResponse[struct {
			Rows []row `json:"rows"`
		}](t, rec)
		require.Empty(t, result.Rows)
	})
	t.Run("work_names", func(t *testing.T) {
		check(t, sender, query, 0, want)
	})
	t.Run("type_and_text_on_same_attachment", func(t *testing.T) {
		check(t, sender, query, other.UniqueAttachmentID, want[1:2])
	})
	t.Run("forwarded_attachments", func(t *testing.T) {
		check(t, reader, "замена дверей", 0, []row{{Number: want[0].Number, ID: door, Name: "Замена дверей"}})
		check(t, reader, query, 0, want[1:2])
	})
}
