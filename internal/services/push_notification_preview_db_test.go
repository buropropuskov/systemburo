package services_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"systemburo/internal/models"
	"systemburo/internal/services"
)

func TestPushApprovalPreviewFromSubmittedApplication(t *testing.T) {
	f := setupIntentFixture(t)
	ctx := context.Background()
	app := f.createApplication(t, f.db)
	require.NoError(t, f.db.Model(&models.Organization{}).Where("id = ?", f.orgID).Update("name", "Организация А").Error)
	require.NoError(t, services.EnqueueApplicationSubmittedNotificationTx(ctx, f.db, app.ID, f.author.ID))
	processed, failed := f.worker.Process(ctx)
	require.Equal(t, 1, processed)
	require.Zero(t, failed)
	var n models.Notification
	require.NoError(t, f.db.Where("user_id = ? AND type = ?", f.approver.ID, services.NotificationTypeApplicationApprovalRequired).Take(&n).Error)
	payload, send, err := services.StoredPushPreviewForTest(f.db, f.approver.ID, n.ID)
	require.NoError(t, err)
	require.True(t, send)
	require.Equal(t, "Новая заявка на согласование", payload.Title)
	require.Equal(t, "Организация А · № INTENT-1", payload.Message)
	require.Equal(t, &app.ID, payload.ApplicationID)
	require.Empty(t, payload.URL)
	_, send, err = services.StoredPushPreviewForTest(f.db, f.author.ID, n.ID)
	require.NoError(t, err)
	require.False(t, send)
	require.NoError(t, f.db.Where("application_id = ? AND user_id = ?", app.ID, f.approver.ID).Delete(&models.ApplicationResponsibleUser{}).Error)
	_, send, err = services.StoredPushPreviewForTest(f.db, f.approver.ID, n.ID)
	require.NoError(t, err)
	require.False(t, send)
}

// Every catalog entry is projected from a committed event, just as it is after
// dequeue. Business-submission fanout is exercised separately above.
func TestPushPreviewForEveryCatalogEvent(t *testing.T) {
	f := setupIntentFixture(t)
	app := f.createApplication(t, f.db)
	viewer := f.approver.ID
	require.NoError(t, f.db.Model(&app).Update("sender_user_id", viewer).Error)
	require.NoError(t, f.db.Model(&models.User{}).Where("id = ?", viewer).Updates(map[string]any{"is_admin": true, "is_super_admin": true}).Error)
	round := models.ApplicationSupplement{ApplicationID: app.ID, Number: 1, Status: models.SupplementAccepted, CreatedByUserID: f.author.ID}
	question := models.ApplicationQuestion{ApplicationID: app.ID, AuthorUserID: f.author.ID, Subject: "Служебный вопрос"}
	file := models.Document{Title: "Документ"}
	news := models.News{Title: "Объявление"}
	feedback := models.Feedback{UserID: viewer, Message: "Обращение"}
	attachment := models.Attachment{ApplicationID: &app.ID, AttachmentType: "cars"}
	for _, record := range []any{&round, &question, &file, &news, &feedback, &attachment, &models.ApplicationApprover{UserID: viewer}} {
		require.NoError(t, f.db.Create(record).Error)
	}
	answer := models.ApplicationAnswer{ApplicationID: app.ID, QuestionID: question.ID, AuthorUserID: f.author.ID}
	car := models.Car{AttachmentID: attachment.ID}
	require.NoError(t, f.db.Create(&answer).Error)
	require.NoError(t, f.db.Create(&car).Error)
	key := strings.Repeat("a", 32)
	details := projectionJSON(t, map[string]any{"event_key": key, "changes": []any{map[string]any{"kind": "cars", "entity_id": car.ID, "field": "removed"}}})
	require.NoError(t, f.db.Create(&models.AuditLog{EntityType: models.AuditEntityApplication, EntityID: &app.ID, Action: "assignments_changed", ActorUserID: &f.author.ID, Details: json.RawMessage(details)}).Error)

	for _, meta := range services.NotificationCatalog() {
		t.Run(meta.Code, func(t *testing.T) {
			code := meta.Code
			facts := map[string]any{}
			ref := map[string]any{"type": code, "v": 1, "facts": facts}
			if strings.HasPrefix(code, "application_") || code == services.NotificationTypeDirectoryPending {
				ref["application_id"], ref["actor_id"] = app.ID, f.author.ID
			}
			switch code {
			case services.NotificationTypeApplicationSupplementReady, services.NotificationTypeApplicationSupplementDecided:
				ref["supplement_id"], facts["outcome"] = round.ID, models.SupplementAccepted
			case services.NotificationTypeApplicationStatusChanged:
				facts["outcome"] = "accepted"
			case services.NotificationTypeApplicationElementsChanged:
				ref["event_key"] = key
			case services.NotificationTypeApplicationQuestion, services.NotificationTypeApplicationAnswer:
				ref["question_id"] = question.ID
				if code == services.NotificationTypeApplicationAnswer {
					ref["answer_id"] = answer.ID
				}
			case services.NotificationTypeDirectoryPending, services.NotificationTypeDirectoryResolved:
				ref["directory_kind"], ref["directory_id"] = "organizations", f.orgID
			case services.NotificationTypeNewsPublished:
				ref["news_id"] = news.ID
			case services.NotificationTypeDocumentPublished:
				ref["document_id"] = file.ID
			case services.NotificationTypeFeedbackCreated, services.NotificationTypeFeedbackAnswered:
				ref["feedback_id"] = feedback.ID
			case services.NotificationTypeTrashRestored:
				ref["entity_kind"], ref["entity_id"] = "cars", car.ID
			case services.NotificationTypePasswordRotationReport:
				ref["variant"] = "marked"
			case services.NotificationTypeDeviceAccessReset:
				facts["had_push"] = true
			case services.NotificationTypeMaintenanceScheduled, services.NotificationTypePasswordExpiring, services.NotificationTypeLoginBlocked, services.NotificationTypeApplicationExpiring:
				facts["at"], facts["until"] = "2026-10-01T10:00:00Z", "2026-10-01T11:00:00Z"
			case services.NotificationTypeErrorSpike:
				facts["window_minutes"], facts["requests"], facts["errors"] = 10, 20, 3
			}
			raw := projectionJSON(t, ref)
			row := models.Notification{UserID: viewer, Type: &code, ProjectionRef: &raw}
			require.NoError(t, f.db.Create(&row).Error)
			got, send, err := services.StoredPushPreviewForTest(f.db, viewer, row.ID)
			require.NoError(t, err)
			require.True(t, send)
			require.Equal(t, code, got.Type)
			require.NotEmpty(t, got.Message)
			require.NotEqual(t, "Есть обновление", got.Message)
			require.NotEmpty(t, got.Title)
			if !meta.Mandatory {
				pref := models.UserNotificationPreference{UserID: viewer, TypeCode: code}
				require.NoError(t, f.db.Where("user_id = ? AND type_code = ?", viewer, code).FirstOrCreate(&pref).Error)
				require.NoError(t, f.db.Model(&pref).Update("enabled", false).Error)
				_, send, err = services.StoredPushPreviewForTest(f.db, viewer, row.ID)
				require.NoError(t, err)
				require.False(t, send)
			}
		})
	}
}
