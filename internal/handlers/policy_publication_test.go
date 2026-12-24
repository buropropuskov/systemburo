package handlers_test

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"
)

func TestPolicyPublicationAtomicStart(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	t.Cleanup(func() { testutil.CleanDB(t, db) })
	td := testutil.SeedTestData(t, db)
	admin := testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID)
	_, user := suppVoteUser(t, e, db, "atomic_reader", td.OrgID, td.CompanyID)
	enableConsent(t, e, admin, "<p>Прежний текст</p>")
	before := gateState(t, e, user)
	send := func(id int, hash string, want int) {
		t.Helper()
		body := transactionIntegrityJSON(t, map[string]any{"text": "<p>Политика</p>", "expected_id": id, "initial_consent": services.InitialConsent{Text: "<p>Согласие</p>", ExpectedHash: hash}})
		rec := testutil.PUT(t, e, pdConsentPath+"/policy", body, testutil.AuthHeader(admin))
		require.Equal(t, want, rec.Code, rec.Body.String())
	}
	send(0, "stale", http.StatusConflict)
	require.Nil(t, gateState(t, e, user).Policy)
	send(0, before.Hash, http.StatusOK)
	after := gateState(t, e, user)
	require.NotNil(t, after.Policy)
	require.Equal(t, "<p>Согласие</p>", after.Text)
	require.Equal(t, before.Version+1, after.Version)
	send(after.Policy.ID, after.Hash, http.StatusConflict)
	require.NotNil(t, after.PublicationID)
	edit := func(text string, status int) {
		t.Helper()
		body := transactionIntegrityJSON(t, map[string]any{"text": text, "expected_id": *after.PublicationID})
		rec := testutil.PUT(t, e, pdConsentPath+"/text", body, testutil.AuthHeader(admin))
		require.Equal(t, status, rec.Code, rec.Body.String())
	}
	edit("<p>Новая редакция</p>", http.StatusOK)
	edit("<p>Устаревший текст</p>", http.StatusConflict)
	latest := gateState(t, e, user)
	require.Equal(t, after.Policy, latest.Policy)
	require.Equal(t, "<p>Новая редакция</p>", latest.Text)
	require.Equal(t, after.Version+1, latest.Version)
}

func TestPolicyPublicationSeparateDecisions(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	t.Cleanup(func() { testutil.CleanDB(t, db) })
	td := testutil.SeedTestData(t, db)
	admin := testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID)
	userID, user := suppVoteUser(t, e, db, "policy_reader", td.OrgID, td.CompanyID)
	headers := testutil.AuthHeader(user)
	const consentText = "<p>Личное согласие</p>"
	const acknowledge = "acknowledge_policy"
	enableConsent(t, e, admin, consentText)
	legacy := gateState(t, e, user)
	require.Nil(t, legacy.Policy)

	publish := func(text string, expectedID int) *models.PDConsentSettings {
		t.Helper()
		body := transactionIntegrityJSON(t, map[string]any{"text": text, "expected_id": expectedID})
		rec := testutil.PUT(t, e, pdConsentPath+"/policy", body, testutil.AuthHeader(admin))
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		settings := testutil.ParseResponse[*models.PDConsentSettings](t, rec)
		require.NotNil(t, settings.Policy)
		require.Positive(t, settings.Policy.ID)
		require.Equal(t, text, settings.Policy.Text)
		require.NotEmpty(t, settings.Policy.Hash)
		require.NotNil(t, settings.PublicationID)
		require.NotEqual(t, settings.Policy.ID, *settings.PublicationID)
		return settings
	}
	post := func(action string, revision models.PDConsentRevision, want int) {
		t.Helper()
		body := struct {
			models.PDConsentRevision
			Action string `json:"action,omitempty"`
		}{revision, action}
		rec := testutil.POST(t, e, acceptPath, transactionIntegrityJSON(t, body), headers)
		require.Equal(t, want, rec.Code, rec.Body.String())
	}
	first := publish("<p>Первая политика</p>", 0)
	state := gateState(t, e, user)
	require.True(t, state.Required)
	require.False(t, state.PolicyAcknowledged)
	require.Equal(t, first.Policy, state.Policy)
	require.Equal(t, first.PublicationID, state.PublicationID)
	require.Greater(t, state.Version, legacy.Version)
	require.Equal(t, consentText, state.Text)
	require.NotEmpty(t, state.Hash)
	consent := models.PDConsentRevision{PublicationID: state.PublicationID, Version: state.Version, Hash: state.Hash}
	policy := models.PDConsentRevision{PublicationID: &first.Policy.ID, Version: first.Policy.Version, Hash: first.Policy.Hash}
	post("", consent, http.StatusConflict)
	post(acknowledge, policy, http.StatusOK)
	afterAck := gateState(t, e, user)
	require.True(t, afterAck.Required)
	require.True(t, afterAck.PolicyAcknowledged)
	wrong := consent
	wrong.PublicationID = &first.Policy.ID
	post("", wrong, http.StatusConflict)
	post("", consent, http.StatusOK)
	require.False(t, gateState(t, e, user).Required)

	// A submitted application must retain this policy even after another publication.
	req := operationSubmitRequest(t, db, operationTestKey(time.Now().UTC(), "d"), nil)
	require.Equal(t, policy, req.DocumentRevision)
	rec := testutil.POST(t, e, "/applications/submit-complete-application", transactionIntegrityJSON(t, req), headers)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	app := testutil.ParseResponse[services.CompleteApplicationResponse](t, rec)

	second := publish("<p>Вторая политика</p>", first.Policy.ID)
	require.Greater(t, second.Policy.Version, first.Policy.Version)
	require.NotEqual(t, first.Policy.ID, second.Policy.ID)
	require.Equal(t, first.PublicationID, second.PublicationID)
	updated := gateState(t, e, user)
	require.True(t, updated.Required)
	require.False(t, updated.PolicyAcknowledged)
	require.Equal(t, second.Policy, updated.Policy)
	require.Equal(t, consent.PublicationID, updated.PublicationID)
	require.Equal(t, consent.Version, updated.Version)
	require.Equal(t, consent.Hash, updated.Hash)
	post(acknowledge, policy, http.StatusConflict)
	next := models.PDConsentRevision{PublicationID: &second.Policy.ID, Version: second.Policy.Version, Hash: second.Policy.Hash}
	wrong = next
	wrong.PublicationID = &first.Policy.ID
	post(acknowledge, wrong, http.StatusConflict)
	post(acknowledge, next, http.StatusOK)
	final := gateState(t, e, user)
	require.True(t, final.PolicyAcknowledged)
	require.False(t, final.Required)

	var ackIDs []int
	require.NoError(t, db.Model(&models.PolicyAcknowledgement{}).Where("user_id = ?", userID).
		Order("id").Pluck("publication_id", &ackIDs).Error)
	require.Equal(t, []int{first.Policy.ID, second.Policy.ID}, ackIDs)
	var grants []models.PDConsent
	require.NoError(t, db.Where("user_id = ? AND consent_type = ?", userID, "pd_processing").Find(&grants).Error)
	require.Len(t, grants, 1)
	require.Equal(t, consent.PublicationID, grants[0].PublicationID)
	require.Nil(t, grants[0].RevokedAt)
	var confirmation models.ApplicationConfirmation
	require.NoError(t, db.Preload("Document").Where("application_id = ?", app.ApplicationID).Take(&confirmation).Error)
	require.Equal(t, policy.PublicationID, confirmation.PublicationID)
	require.Equal(t, policy.Version, confirmation.DocumentVersion)
	require.Equal(t, policy.Hash, confirmation.DocumentHash)
	require.Equal(t, first.Policy.Text, confirmation.Document.Text)
}

func TestPolicyPublicationLegacyApplicationAndSupplement(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	t.Cleanup(func() { testutil.CleanDB(t, db) })
	td := testutil.SeedTestData(t, db)
	admin := testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID)
	senderID, sender := suppVoteUser(t, e, db, "legacy_policy_sender", td.OrgID, td.CompanyID)
	headers := testutil.AuthHeader(sender)
	now := time.Now().UTC()
	require.NoError(t, db.Create(&models.UserPermissionOverride{
		UserID: senderID, PermissionKey: services.KeyActionSupplementApplication, Value: "allow", GrantedAt: now,
	}).Error)

	// Keep the personal consent gate disabled to isolate the submission document.
	const legacyText = "<p>Документ до разделения</p>"
	require.Equal(t, http.StatusOK, savePDConsentText(t, e, admin, legacyText).Code)
	req := operationSubmitRequest(t, db, operationTestKey(now, "a"), nil)
	req.Attachments[0].EntryDateFrom = testutil.Ptr(now.AddDate(0, 0, 1).Format(time.DateOnly))
	req.Attachments[0].EntryDateTo = testutil.Ptr(now.AddDate(0, 0, 7).Format(time.DateOnly))
	legacy := req.DocumentRevision
	require.Nil(t, legacy.PublicationID)
	const submitPath = "/applications/submit-complete-application"
	rec := testutil.POST(t, e, submitPath, transactionIntegrityJSON(t, req), headers)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	app := testutil.ParseResponse[services.CompleteApplicationResponse](t, rec)
	var attachment models.Attachment
	require.NoError(t, db.Where("application_id = ?", app.ApplicationID).Take(&attachment).Error)
	var original models.ApplicationConfirmation
	require.NoError(t, db.Preload("Document").Where("application_id = ?", app.ApplicationID).Take(&original).Error)
	require.Nil(t, original.PublicationID)
	require.Nil(t, original.SupplementID)
	require.Equal(t, legacy.Version, original.DocumentVersion)
	require.Equal(t, legacy.Hash, original.DocumentHash)
	require.Equal(t, legacyText, original.Document.Text)

	const policyText = "<p>Политика после разделения</p>"
	body := transactionIntegrityJSON(t, map[string]any{"text": policyText, "expected_id": 0})
	rec = testutil.PUT(t, e, pdConsentPath+"/policy", body, testutil.AuthHeader(admin))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	settings := testutil.ParseResponse[*models.PDConsentSettings](t, rec)
	require.NotNil(t, settings.Policy)
	policy := settings.Policy

	// A second submission from an old tab must not be mistaken for an idempotent retry.
	req.RequestIdempotencyKey = operationTestKey(now, "b")
	rec = testutil.POST(t, e, submitPath, transactionIntegrityJSON(t, req), headers)
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	require.Equal(t, "true", rec.Header().Get("X-Document-Revision-Changed"))
	var count int64
	require.NoError(t, db.Model(&models.Application{}).Where("sender_user_id = ?", senderID).Count(&count).Error)
	require.EqualValues(t, 1, count)

	path := fmt.Sprintf("/applications/%d/supplements", app.ApplicationID)
	add := services.CreateSupplementRequest{
		ApplicationConfirmationInput: services.ApplicationConfirmationInput{DocumentRevision: legacy},
		DataApproval:                 true,
		RequestIdempotencyKey:        operationTestKey(now, "c"),
		Additions: []services.SupplementAddition{{
			AttachmentID: attachment.ID,
			Vehicles:     []services.VehicleInput{{CarNumber: "Б222ББ777", CarBrand: "ГАЗель"}},
		}},
	}
	rec = testutil.POST(t, e, path, transactionIntegrityJSON(t, add), headers)
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	require.Equal(t, "true", rec.Header().Get("X-Document-Revision-Changed"))
	require.NoError(t, db.Model(&models.ApplicationSupplement{}).Where("application_id = ?", app.ApplicationID).Count(&count).Error)
	require.Zero(t, count)

	add.DocumentRevision = models.PDConsentRevision{PublicationID: &policy.ID, Version: policy.Version, Hash: policy.Hash}
	rec = testutil.POST(t, e, path, transactionIntegrityJSON(t, add), headers)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	supplement := testutil.ParseResponse[services.CreateSupplementResponse](t, rec)
	var saved []models.ApplicationConfirmation
	require.NoError(t, db.Preload("Document").Where("application_id = ?", app.ApplicationID).Order("id").Find(&saved).Error)
	require.Len(t, saved, 2)
	require.Equal(t, original, saved[0])
	require.Equal(t, &supplement.SupplementID, saved[1].SupplementID)
	require.Equal(t, &policy.ID, saved[1].PublicationID)
	require.Equal(t, policy.Version, saved[1].DocumentVersion)
	require.Equal(t, policy.Hash, saved[1].DocumentHash)
	require.Equal(t, policyText, saved[1].Document.Text)
}
