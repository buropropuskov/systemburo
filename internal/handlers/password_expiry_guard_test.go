package handlers_test

import (
	"context"
	"testing"
	"time"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestRotation_GuardExpiryAndManualReset(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	ctx := context.Background()
	svc, settings := rotationEnv(t, db)
	_, err := settings.Update(ctx, "password.rotation_enabled", "true")
	require.NoError(t, err)
	policy := settings.GetPasswordPolicy()
	require.Positive(t, policy.RotationNotifyDaysBefore)
	status := services.NewPasswordRotationStatusService(db, settings, nil, time.UTC)
	before, err := status.Get(ctx)
	require.NoError(t, err)

	deadline := time.Now().AddDate(0, 0, -policy.RotationDays)
	soon := deadline.Add(time.Duration(policy.RotationNotifyDaysBefore) * 12 * time.Hour)
	expired := deadline.AddDate(0, 0, -2)
	postType := securityTypeID(t, db)
	makePost := func(login, email string, changed time.Time) models.User {
		t.Helper()
		u := mkRotationUser(t, db, td, login, email, changed)
		require.NoError(t, db.Model(&models.User{}).Where("id = ?", u.ID).Update("type_id", postType).Error)
		return u
	}
	post := makePost("guard_soon", "guard_soon@example.invalid", soon)
	overdue := makePost("guard_expired", "guard_expired@example.invalid", expired)
	noMail := makePost("guard_without_mail", "", expired)
	worker := mkRotationUser(t, db, td, "worker_soon", "soon@example.invalid", soon)
	past := mkRotationUser(t, db, td, "worker_expired", "expired@example.invalid", expired)

	after, err := status.Get(ctx)
	require.NoError(t, err)
	require.Equal(t, 4, after.Eligible-before.Eligible)
	require.Equal(t, 1, after.WithoutEmail-before.WithoutEmail)
	require.Equal(t, 1, after.Expired-before.Expired)
	require.Equal(t, 1, after.ExpiringSoon-before.ExpiringSoon)

	svc.NotifyExpiring(ctx)
	ids := []int{post.ID, overdue.ID, noMail.ID, worker.ID, past.ID}
	var recipients, notified []int
	require.NoError(t, db.Model(&models.EmailMessage{}).Where("user_id IN ? AND template_code = ?", ids, services.MailTemplatePasswordExpiring).Pluck("user_id", &recipients).Error)
	require.Equal(t, []int{worker.ID}, recipients)
	require.NoError(t, db.Model(&models.Notification{}).Where("user_id IN ? AND type = ?", ids, services.NotificationTypePasswordExpiring).Pluck("user_id", &notified).Error)
	require.Equal(t, []int{worker.ID}, notified)

	// Пароль поста по-прежнему может выдать администратор из карточки.
	actor := s1FixtureActor(t, db)
	require.NoError(t, svc.RotateOne(ctx, post.Username, actor))
	var issued int64
	require.NoError(t, db.Model(&models.EmailMessage{}).Where("user_id = ? AND template_code = ?", post.ID, services.MailTemplatePasswordRotated).Count(&issued).Error)
	require.EqualValues(t, 1, issued)

	result, err := svc.Run(ctx, actor)
	require.NoError(t, err)
	require.Contains(t, result.NoMailLogins, noMail.Username)
	var bulk int64
	require.NoError(t, db.Model(&models.EmailMessage{}).Where("user_id = ? AND template_code = ?", overdue.ID, services.MailTemplatePasswordRotated).Count(&bulk).Error)
	require.EqualValues(t, 1, bulk)
}
