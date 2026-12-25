package handlers_test

import (
	"database/sql"
	"net/http"
	"testing"

	"systemburo/internal/crypto"
	"systemburo/internal/models"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestContacts_ClearAndRefillEncryptedEmail(t *testing.T) {
	// SetupTestApp сбрасывает ключ, поэтому запоминаем его до настройки приложения.
	previousKey := crypto.GetGlobalKey()
	t.Cleanup(func() { crypto.SetGlobalKey(previousKey) })
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	headers := testutil.AuthHeader(testutil.RegisterAdmin(t, e, td.OrgID, td.CompanyID))
	key := contactsKey()
	crypto.SetGlobalKey(key)

	const username = "contact_clear"
	testutil.RegisterAndLogin(t, e, username, "password123456789012345678901234", 1, td.OrgID, td.CompanyID)
	update := func(body string) {
		t.Helper()
		rec := testutil.PUT(t, e, "/users/"+username+"/info", body, headers)
		require.Equal(t, http.StatusOK, rec.Code)
	}
	stored := func() (sql.NullString, sql.NullString) {
		t.Helper()
		var email, digest sql.NullString
		require.NoError(t, db.Raw("SELECT email, email_hmac FROM users WHERE username = ?", username).
			Row().Scan(&email, &digest))
		return email, digest
	}
	checkAddress := func(want string) {
		t.Helper()
		email, digest := stored()
		require.True(t, email.Valid)
		require.NotEmpty(t, email.String)
		require.NotEqual(t, want, email.String)
		require.True(t, digest.Valid)
		require.Equal(t, crypto.ComputeHMAC(models.NormalizeEmailForHMAC(want), key), digest.String)
		user := fetchUser(t, db, username)
		require.NotNil(t, user.Email)
		require.Equal(t, want, *user.Email)
	}

	update(`{"email":"first@example.org"}`)
	checkAddress("first@example.org")
	for _, body := range []string{`{"email":""}`, `{"email":"   "}`} {
		update(body)
		// Счётчик рассылки читает колонки напрямую, до расшифровки моделью.
		email, digest := stored()
		require.True(t, email.Valid)
		require.Empty(t, email.String)
		require.False(t, digest.Valid, "после очистки email_hmac должен быть SQL NULL")
		saved := fetchUser(t, db, username)
		require.NotNil(t, saved.Email)
		require.Empty(t, *saved.Email)

		update(`{"email":"  New.Box@example.org  "}`)
		checkAddress("New.Box@example.org")
	}
}
