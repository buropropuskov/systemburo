package handlers_test

import (
	"context"
	"net/http"
	"testing"
	"time"

	"systemburo/internal/entityarchive"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestSessionArchive_OrganizationImportRequiresNewLogin(t *testing.T) {
	e, db, uploadDir, cleanup := testutil.SetupTestAppWithUploads(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	f := setupExportFixture(t, db, uploadDir)
	ctx := context.Background()
	const pass = "session-archive-fixture"
	const owner, neighbour = "export-sender", "export-stranger"
	require.NoError(t, db.Model(&models.User{}).Where("username IN ?", []string{owner, neighbour}).
		Update("password", services.HashPassword(pass)).Error)
	login := func(name string) (http.Header, http.Header) {
		t.Helper()
		access, refresh := testutil.LoginUser(t, e, name, pass)
		cookie := http.Header{}
		cookie.Set("Cookie", services.RefreshCookieName+"="+refresh)
		return testutil.AuthHeader(access), cookie
	}
	status := func(headers http.Header) int {
		t.Helper()
		return testutil.GET(t, e, timeoutSessionPath, headers).Code
	}
	old, cookie := login(owner)
	other, _ := login(neighbour)
	require.Equal(t, http.StatusOK, status(old))
	require.Equal(t, http.StatusOK, status(other))
	crypt := testExportCrypto(t)
	recorder := services.NewAuditRecorder(db)
	archive, err := entityarchive.Export(ctx, db, entityarchive.TypeOrganization, f.org.ID, entityarchive.ExportOptions{
		Root: t.TempDir(), UploadPath: uploadDir, Crypto: crypt, Recorder: recorder, Now: time.Now(),
	})
	require.NoError(t, err)
	for _, entry := range archive.Manifest.Tables {
		require.NotContains(t, []string{"auth_sessions", "refresh_tokens"}, entry.Table)
	}

	_, err = entityarchive.Purge(ctx, db, entityarchive.TypeOrganization, f.org.ID, archive.Dir, entityarchive.PurgeOptions{
		Basis: entityarchive.BasisOperator, UploadPath: uploadDir, Decrypt: crypt, Recorder: recorder, Apply: true,
	})
	require.NoError(t, err)
	var count int64
	require.NoError(t, db.Model(&models.AuthSession{}).Where("user_id = ?", f.app.SenderUserID).Count(&count).Error)
	require.Zero(t, count)
	require.Equal(t, http.StatusUnauthorized, status(old))
	require.Equal(t, http.StatusOK, status(other))

	// Не очищаем БД между удалением и импортом: повторно появляется тот же user_id.
	_, err = entityarchive.Import(ctx, db, archive.Dir, entityarchive.ImportOptions{
		UploadPath: t.TempDir(), Decrypt: crypt, Recorder: recorder, Apply: true,
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusUnauthorized, status(old))
	require.Equal(t, http.StatusUnauthorized, testutil.POST(t, e, "/refresh-token", "{}", cookie).Code)
	fresh, _ := login(owner)
	require.Equal(t, http.StatusOK, status(fresh))
	require.Equal(t, http.StatusUnauthorized, status(old))
	require.Equal(t, http.StatusOK, status(other))
}
