package handlers_test

import (
	"context"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestDeviceLoginPasswordRotationAfterLogout(t *testing.T) {
	for _, path := range []string{"card", "manual-batch", "scheduled-expiry"} {
		t.Run(path, func(t *testing.T) {
			_, db, cleanup := testutil.SetupTestApp(t)
			defer cleanup()
			testutil.CleanDB(t, db)
			td := testutil.SeedTestData(t, db)
			owner := s1PolicyUser(t, db, td, "device_rotation_owner", false, false)
			actor := s1FixtureActor(t, db)
			svc, settings := rotationEnv(t, db)
			ctx := context.Background()
			p := signInProfile(t, db, owner, services.NewBrowserKey())
			p.enable(t, db, true)
			require.NoError(t, newRefreshService(db).Logout(ctx, owner.Username, models.LogoutRequest{RefreshToken: p.refresh}, nil))
			require.Zero(t, liveSessionCount(t, db, owner.ID))
			before, sub := p.state(t, db)
			require.True(t, before.IsPersonal)
			require.True(t, before.ShowDetailsAfterLogout)
			require.NotNil(t, before.TrustedUntil)
			require.False(t, sub.Paused)

			switch path {
			case "card":
				require.NoError(t, svc.RotateOne(ctx, owner.Username, actor))
			case "manual-batch":
				result, err := svc.Run(ctx, actor)
				require.NoError(t, err)
				require.Positive(t, result.Changed)
			case "scheduled-expiry":
				changed := p.session.LastActivityAt.AddDate(0, 0, -settings.GetPasswordPolicy().RotationDays-2)
				require.NoError(t, db.Model(&owner).Updates(map[string]any{"password_changed_at": changed, "must_change_password": false}).Error)
				result, err := svc.MarkExpired(ctx)
				require.NoError(t, err)
				require.Positive(t, result.Marked)
			}

			after, sub := p.state(t, db)
			require.True(t, after.PushEnabled)
			if path == "scheduled-expiry" {
				require.True(t, after.IsPersonal)
				require.True(t, after.ShowDetailsAfterLogout)
				require.Equal(t, before.TrustedUntil, after.TrustedUntil)
				require.False(t, sub.Paused)
				return
			}
			require.False(t, after.IsPersonal)
			require.False(t, after.ShowDetailsAfterLogout)
			require.Nil(t, after.TrustedUntil)
			require.True(t, sub.Paused)
		})
	}
}
