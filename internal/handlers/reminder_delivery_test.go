package handlers_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestReminderService_Delivery(t *testing.T) {
	for _, scenario := range []string{"legacy_null_approval", "archived_recipient", "banned_recipient"} {
		t.Run(scenario, func(t *testing.T) {
			_, db, _ := testutil.SetupTestApp(t)
			svc, _ := newReminderServices(db)
			ctx := context.Background()

			orgID := newReminderOrg(t, db)
			senderID := newReminderUser(t, db, "sender")
			approverID := newReminderUser(t, db, "approver")
			appID := newReminderApp(t, db, orgID, senderID, models.StatusProcessing, models.ConfirmationPending)
			defer cleanupReminderFixture(db, []int{appID}, []int{senderID, approverID}, orgID)
			respID := newResponsible(t, db, appID, approverID, true, pendingStatus(), 4)

			if scenario == "legacy_null_approval" {
				// При INSERT GORM подставляет pending вместо nil. В старых строках возможен SQL NULL.
				require.NoError(t, db.Model(&models.ApplicationResponsibleUser{}).Where("id = ?", respID).
					UpdateColumn("approval_status", nil).Error)
				require.Nil(t, loadResponsible(t, db, respID).ApprovalStatus)
			} else {
				user := db.Model(&models.User{}).Where("id = ?", approverID)
				require.NoError(t, user.Updates(map[string]any{
					"is_active": scenario != "archived_recipient",
					"is_banned": scenario == "banned_recipient",
				}).Error)

				require.NoError(t, svc.SendPendingReminders(ctx))
				require.Zero(t, countReminderNotifications(t, db, approverID))
				skipped := loadResponsible(t, db, respID)
				require.Zero(t, skipped.ReminderCount)
				require.Nil(t, skipped.LastReminderAt)

				require.NoError(t, db.Model(&models.User{}).Where("id = ?", approverID).
					Updates(map[string]any{"is_active": true, "is_banned": false}).Error)
			}

			require.NoError(t, svc.SendPendingReminders(ctx))
			require.EqualValues(t, 1, countReminderNotifications(t, db, approverID))
			sent := loadResponsible(t, db, respID)
			require.Equal(t, 1, sent.ReminderCount)
			require.NotNil(t, sent.LastReminderAt)

			require.NoError(t, svc.SendPendingReminders(ctx))
			require.EqualValues(t, 1, countReminderNotifications(t, db, approverID))
			again := loadResponsible(t, db, respID)
			require.Equal(t, 1, again.ReminderCount)
			require.Equal(t, sent.LastReminderAt, again.LastReminderAt)
		})
	}
}

func TestReminderService_MarkerRollback(t *testing.T) {
	_, db, _ := testutil.SetupTestApp(t)
	svc, _ := newReminderServices(db)
	ctx := context.Background()
	orgID := newReminderOrg(t, db)
	sender := newReminderUser(t, db, "sender")
	approver := newReminderUser(t, db, "approver")
	app := newReminderApp(t, db, orgID, sender, models.StatusProcessing, models.ConfirmationPending)
	defer cleanupReminderFixture(db, []int{app}, []int{sender, approver}, orgID)
	id := newResponsible(t, db, app, approver, true, pendingStatus(), 4)
	type markerKey struct{}
	ctx = context.WithValue(ctx, markerKey{}, id)
	const cb = "test:reminder_marker_failure"
	failed := false
	require.NoError(t, db.Callback().Update().After("gorm:update").Register(cb, func(tx *gorm.DB) {
		if tx.Statement.Table == "application_responsible_users" && tx.Statement.Context.Value(markerKey{}) == id && !failed {
			failed = true
			_ = tx.AddError(errors.New("test marker failure"))
		}
	}))
	defer db.Callback().Update().Remove(cb)
	require.NoError(t, svc.SendPendingReminders(ctx))
	require.True(t, failed)
	require.Zero(t, countReminderNotifications(t, db, approver))
	require.Nil(t, loadResponsible(t, db, id).LastReminderAt)
	require.NoError(t, svc.SendPendingReminders(ctx))
	require.EqualValues(t, 1, countReminderNotifications(t, db, approver))
	require.Equal(t, 1, loadResponsible(t, db, id).ReminderCount)
}

func TestReminderService_LockedAssignment(t *testing.T) {
	_, db, _ := testutil.SetupTestApp(t)
	svc, _ := newReminderServices(db)
	ctx := context.Background()
	orgID := newReminderOrg(t, db)
	sender := newReminderUser(t, db, "sender")
	approver := newReminderUser(t, db, "approver")
	app := newReminderApp(t, db, orgID, sender, models.StatusProcessing, models.ConfirmationPending)
	defer cleanupReminderFixture(db, []int{app}, []int{sender, approver}, orgID)
	id := newResponsible(t, db, app, approver, true, pendingStatus(), 4)

	lock := db.Begin()
	require.NoError(t, lock.Error)
	defer lock.Rollback()
	require.NoError(t, lock.Exec("SELECT id FROM application_responsible_users WHERE id = ? FOR UPDATE", id).Error)
	bounded, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	require.NoError(t, svc.SendPendingReminders(bounded))
	require.NoError(t, bounded.Err())
	require.Zero(t, countReminderNotifications(t, db, approver))
	require.NoError(t, lock.Rollback().Error)
	require.NoError(t, svc.SendPendingReminders(ctx))
	require.NoError(t, svc.SendPendingReminders(ctx))
	require.EqualValues(t, 1, countReminderNotifications(t, db, approver))
	require.Equal(t, 1, loadResponsible(t, db, id).ReminderCount)
}
