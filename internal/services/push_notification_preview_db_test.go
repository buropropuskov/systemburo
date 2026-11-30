package services_test

import (
	"context"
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
