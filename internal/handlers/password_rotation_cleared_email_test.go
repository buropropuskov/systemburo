package handlers_test

import (
	"context"
	"testing"
	"time"

	"systemburo/internal/crypto"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestRotation_ClearedEmail(t *testing.T) {
	for _, tc := range []struct {
		name string
		key  []byte
	}{
		{"encrypted", contactsKey()},
		{"plaintext", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, db, cleanup := testutil.SetupTestApp(t)
			defer cleanup()
			testutil.CleanDB(t, db)
			defer testutil.CleanDB(t, db)
			td := testutil.SeedTestData(t, db)
			previous := crypto.GetGlobalKey()
			crypto.SetGlobalKey(tc.key)
			defer crypto.SetGlobalKey(previous)

			ctx := context.Background()
			actor := s1FixtureActor(t, db)
			rotation, settings := rotationEnv(t, db)
			_, err := settings.Update(ctx, "password.rotation_enabled", "true")
			require.NoError(t, err)
			policy := settings.GetPasswordPolicy()
			require.Positive(t, policy.RotationNotifyDaysBefore)
			// Все записи находятся в середине одного периода предупреждения.
			now := time.Now().UTC()
			changedAt := now.AddDate(0, 0, -policy.RotationDays).Add(time.Duration(policy.RotationNotifyDaysBefore) * 12 * time.Hour)
			status := services.NewPasswordRotationStatusService(db, settings, nil, time.UTC)
			before, err := status.Get(ctx)
			require.NoError(t, err)

			// Воспроизводим обе колонки прежней версии без вызова новых хуков.
			old := mkRotationUser(t, db, td, "rot_old_clear", "previous@example.org", changedAt)
			empty, err := crypto.Encrypt("", tc.key)
			require.NoError(t, err)
			if tc.key != nil {
				require.NotEmpty(t, empty)
			} else {
				empty = " \t "
			}
			require.NoError(t, db.Table("users").Where("id = ?", old.ID).UpdateColumns(map[string]any{
				"email":      empty,
				"email_hmac": crypto.ComputeHMAC(models.NormalizeEmailForHMAC(""), tc.key),
			}).Error)
			cleared := mkRotationUser(t, db, td, "rot_new_clear", "clear@example.org", changedAt)
			users := services.NewUserService(db, services.NewNotificationService(db))
			require.NoError(t, users.UpdateInfo(ctx, actor, cleared.Username,
				models.UpdateUserInfoRequest{Email: strPtr(" \t ")}))
			missing := mkRotationUser(t, db, td, "rot_null_email", "", changedAt)
			const address = "rotation@example.org"
			valid := mkRotationUser(t, db, td, "rot_valid_email", address, changedAt)

			after, err := status.Get(ctx)
			require.NoError(t, err)
			require.Equal(t, 1, after.Eligible-before.Eligible)
			require.Equal(t, 3, after.WithoutEmail-before.WithoutEmail)
			require.Equal(t, 1, after.ExpiringSoon-before.ExpiringSoon)

			ids := []int{old.ID, cleared.ID, missing.ID, valid.ID}
			checkLetter := func(template string) {
				t.Helper()
				var letters []models.EmailMessage
				require.NoError(t, db.Select("user_id", "to_address").Where("user_id IN ? AND template_code = ?", ids, template).Find(&letters).Error)
				require.Len(t, letters, 1)
				require.Equal(t, &valid.ID, letters[0].UserID)
				require.Equal(t, address, letters[0].ToAddress)
			}
			rotation.NotifyExpiring(ctx)
			checkLetter(services.MailTemplatePasswordExpiring)
			var warned []int
			require.NoError(t, db.Model(&models.Notification{}).Where("user_id IN ? AND type = ?", ids,
				services.NotificationTypePasswordExpiring).Pluck("user_id", &warned).Error)
			require.Equal(t, []int{valid.ID}, warned)

			result, err := rotation.Run(ctx, actor)
			require.NoError(t, err)
			checkLetter(services.MailTemplatePasswordRotated)
			for _, skipped := range []models.User{old, cleared, missing} {
				require.Contains(t, result.NoMailLogins, skipped.Username)
				var unchanged models.User
				require.NoError(t, db.First(&unchanged, skipped.ID).Error)
				require.Equal(t, skipped.Password, unchanged.Password)
				require.Nil(t, unchanged.PasswordRotatedAt)
			}
			var rotated models.User
			require.NoError(t, db.First(&rotated, valid.ID).Error)
			require.NotEqual(t, valid.Password, rotated.Password)
			require.NotNil(t, rotated.PasswordRotatedAt)
		})
	}
}
