package handlers_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"systemburo/internal/config"
	"systemburo/internal/handlers"
	"systemburo/internal/middleware"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func consentDeliveryFixture(t *testing.T) (*echo.Echo, *gorm.DB, int, string) {
	t.Helper()
	app, base, cleanup := testutil.SetupTestApp(t)
	t.Cleanup(cleanup)
	testutil.CleanDB(t, base)
	t.Cleanup(func() { testutil.CleanDB(t, base) })
	td := testutil.SeedTestData(t, base)
	seedOptionalConsentDocument(t, base)
	id, token := suppVoteUser(t, app, base, "consent_delivery", td.OrgID, td.CompanyID)

	// Use a private GORM callback registry, never the cached test application's.
	db := authIntegrityDB(t, base, nil)
	service := services.NewConsentService(db)
	settings := services.NewSettingsService(db, &config.Config{PaginationMaxLimit: 100})
	gate := services.NewPDConsentGateService(service, settings, 0)
	h := handlers.NewConsentHandler(service, gate, settings, db)
	e := echo.New()
	e.Validator = app.Validator
	e.HTTPErrorHandler = app.HTTPErrorHandler
	group := e.Group("/api/consents")
	group.Use(middleware.JWTAuth([]byte(testutil.TestJWTSecret), services.NewSessionAccessService(db, testutil.TestJWTRefreshSecret)))
	group.GET("/gate", h.GetGate)
	group.POST("", h.Grant)
	group.DELETE("/:type", h.Revoke)
	return e, db, id, token
}

func TestConsentHistoryDeliveryAfterAuditFailure(t *testing.T) {
	e, db, id, token := consentDeliveryFixture(t)
	headers := testutil.AuthHeader(token)
	const fault = "test:consent_history_audit_failure"
	require.NoError(t, db.Callback().Create().Before("gorm:create").Register(fault, func(tx *gorm.DB) {
		if tx.Statement.Table == (models.AuditLog{}).TableName() {
			tx.AddError(errors.New("audit insert unavailable"))
		}
	}))

	rec := testutil.POST(t, e, "/consents", displayedConsentBody(t, e, token), headers)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var granted models.PDConsent
	require.NoError(t, db.Where("user_id = ? AND consent_type = ?", id, services.ConsentTypePDProcessing).Take(&granted).Error)
	require.True(t, granted.Granted)
	require.Nil(t, granted.RevokedAt)

	rec = testutil.DELETE(t, e, "/consents/pd_processing", headers)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var revoked models.PDConsent
	require.NoError(t, db.First(&revoked, granted.ID).Error)
	require.False(t, revoked.Granted)
	require.NotNil(t, revoked.RevokedAt)

	actions := []string{models.UserActionConsentGranted, models.UserActionConsentRevoked}
	history := func() []models.AuditLog {
		t.Helper()
		var rows []models.AuditLog
		require.NoError(t, db.Where("entity_type = ? AND entity_id = ? AND action IN ?", models.AuditEntityUser, id, actions).
			Order("id").Find(&rows).Error)
		return rows
	}
	require.Empty(t, history())
	var pending []models.ConsentHistoryEvent
	require.NoError(t, db.Where("user_id = ?", id).Order("id").Find(&pending).Error)
	require.Len(t, pending, 2)
	require.True(t, pending[0].OccurredAt.Equal(granted.GrantedAt))
	require.True(t, pending[1].OccurredAt.Equal(*revoked.RevokedAt))
	for i, event := range pending {
		require.Equal(t, actions[i], event.Action)
		require.Positive(t, event.Attempts)
	}

	require.NoError(t, db.Callback().Create().Remove(fault))
	require.NoError(t, db.Model(&models.ConsentHistoryEvent{}).Where("user_id = ?", id).Update("next_attempt_at", time.Unix(1, 0)).Error)
	require.NoError(t, services.DeliverConsentHistory(context.Background(), db))
	var count int64
	require.NoError(t, db.Model(&models.ConsentHistoryEvent{}).Where("user_id = ?", id).Count(&count).Error)
	require.Zero(t, count)
	rows := history()
	require.Len(t, rows, 2)
	for i, row := range rows {
		require.Equal(t, actions[i], row.Action)
		require.Equal(t, &id, row.ActorUserID)
		require.True(t, pending[i].OccurredAt.Equal(row.CreatedAt))
		require.JSONEq(t, string(pending[i].Details), string(row.Details))
	}
	require.NoError(t, services.DeliverConsentHistory(context.Background(), db))
	require.Equal(t, rows, history())
}

func TestConsentHistoryDeliveryRevokeRollsBackWhenQueueUnavailable(t *testing.T) {
	e, db, id, token := consentDeliveryFixture(t)
	headers := testutil.AuthHeader(token)
	rec := testutil.POST(t, e, "/consents", displayedConsentBody(t, e, token), headers)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	calls := transactionIntegrityCreateFault(t, db, "consent_history_events", 1, func(tx *gorm.DB) {
		tx.AddError(errors.New("consent event insert unavailable"))
	})
	rec = testutil.DELETE(t, e, "/consents/pd_processing", headers)
	require.Equal(t, http.StatusInternalServerError, rec.Code, rec.Body.String())
	require.Equal(t, 1, *calls)
	var consent models.PDConsent
	require.NoError(t, db.Where("user_id = ? AND consent_type = ?", id, services.ConsentTypePDProcessing).Take(&consent).Error)
	require.True(t, consent.Granted)
	require.Nil(t, consent.RevokedAt)
	var count int64
	require.NoError(t, db.Model(&models.AuditLog{}).Where("entity_type = ? AND entity_id = ? AND action = ?",
		models.AuditEntityUser, id, models.UserActionConsentRevoked).Count(&count).Error)
	require.Zero(t, count)
}

func TestConsentHistoryDeliveryAtomicRemovalAndConcurrentClaim(t *testing.T) {
	e, db, id, token := consentDeliveryFixture(t)
	rec := testutil.POST(t, e, "/consents", displayedConsentBody(t, e, token), testutil.AuthHeader(token))
	require.Equal(t, http.StatusOK, rec.Code)
	const fault = "test:consent_ack_failure"
	reset := false
	attemptedBeforeReset := false
	require.NoError(t, db.Callback().Delete().Before("gorm:delete").Register(fault, func(tx *gorm.DB) {
		if tx.Statement.Table == "consent_history_events" {
			attemptedBeforeReset = !reset
			tx.AddError(errors.New("simulated failure after history insert"))
		}
	}))
	ctx := services.WithImpersonator(t.Context(), id+2)
	svc := services.NewConsentService(db)
	require.NoError(t, svc.Revoke(ctx, id, services.ConsentTypePDProcessing, id+1, func(subject int) { reset = subject == id }))
	require.True(t, reset)
	require.False(t, attemptedBeforeReset)
	require.NoError(t, db.Callback().Delete().Remove(fault))
	var pending models.ConsentHistoryEvent
	require.NoError(t, db.Where("user_id = ?", id).Take(&pending).Error)
	require.Equal(t, models.UserActionConsentRevoked, pending.Action)
	require.NoError(t, db.Model(&pending).Update("next_attempt_at", time.Unix(1, 0)).Error)
	var count int64
	history := db.Model(&models.AuditLog{}).Where("entity_type = ? AND entity_id = ? AND action = ?", models.AuditEntityUser, id, models.UserActionConsentRevoked)
	require.NoError(t, history.Count(&count).Error)
	require.Zero(t, count)
	// A second worker must skip an already claimed row, even if its owner rolls back.
	owner := db.Begin()
	require.NoError(t, owner.Error)
	defer owner.Rollback()
	require.NoError(t, owner.Exec("SELECT id FROM consent_history_events WHERE id = ? FOR UPDATE", pending.ID).Error)
	limited, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	require.NoError(t, services.DeliverConsentHistory(limited, db))
	require.NoError(t, history.Count(&count).Error)
	require.Zero(t, count)
	require.NoError(t, owner.Rollback().Error)
	for range 2 {
		require.NoError(t, services.DeliverConsentHistory(t.Context(), db))
	}
	var entries []models.AuditLog
	require.NoError(t, history.Find(&entries).Error)
	require.Len(t, entries, 1)
	require.NotNil(t, entries[0].ActorUserID)
	require.Equal(t, id+1, *entries[0].ActorUserID)
	var details map[string]any
	require.NoError(t, json.Unmarshal(entries[0].Details, &details))
	require.Equal(t, true, details["by_admin"])
	require.Equal(t, float64(id+2), details["impersonated_by"])
	require.NotContains(t, details, "ip_address")
	require.NotContains(t, details, "text")
}
