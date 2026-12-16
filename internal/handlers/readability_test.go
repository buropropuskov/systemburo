package handlers_test

import (
	"bytes"
	"crypto/rand"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"systemburo/internal/crypto"
	"systemburo/internal/database"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"
)

func TestCheckReadabilitySnapshot(t *testing.T) {
	e, db, dir, cleanup := testutil.SetupTestAppWithUploads(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	key, other := make([]byte, 32), make([]byte, 32)
	_, err := rand.Read(key)
	require.NoError(t, err)
	_, err = rand.Read(other)
	require.NoError(t, err)
	defer crypto.SetGlobalKey(crypto.GetGlobalKey())
	crypto.SetGlobalKey(key)

	check := func(k []byte) (database.ReadabilityReport, error) {
		return database.CheckReadability(t.Context(), db, k, dir, services.ApplicationFilesDir)
	}
	_, err = check(nil)
	require.Error(t, err)
	require.NoError(t, database.EnsureEncryptionKeyMatches(db, key))
	_, err = check(other)
	require.Error(t, err)

	token := testutil.RegisterAndLogin(t, e, "readcheck", "pass123", 1, td.OrgID, td.CompanyID)
	file := uploadDraftFile(t, e, token, "source.pdf", []byte("%PDF-1.4\nexample"))
	var stored models.ApplicationFile
	require.NoError(t, db.First(&stored, file.ID).Error)
	require.True(t, stored.Encrypted)
	const email = "Test@Example.invalid"
	enc, err := crypto.Encrypt(email, key)
	require.NoError(t, err)
	digest := crypto.ComputeHMAC(models.NormalizeEmailForHMAC(email), key)
	require.NoError(t, db.Exec("UPDATE users SET email = ?, email_hmac = ? WHERE id = ?", enc, digest, stored.UploadedBy).Error)
	msg := models.EmailMessage{
		ToAddress: email, TemplateCode: "example", Subject: "Example", Body: "example",
		Status: models.EmailStatusPending, CreatedAt: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
	}
	require.NoError(t, db.Create(&msg).Error)

	good, err := check(key)
	require.NoError(t, err)
	require.GreaterOrEqual(t, good.Values, int64(2))
	require.Positive(t, good.Indexes)
	require.EqualValues(t, 1, good.Files)
	require.Zero(t, good.UnencryptedFiles)

	// Контрольная запись по-прежнему верна. В одной строке другой ключ,
	// у другой неверный поисковый индекс, в файле отсутствует конец потока.
	bad, err := crypto.Encrypt("example", other)
	require.NoError(t, err)
	require.NoError(t, db.Exec("UPDATE email_messages SET body = ? WHERE id = ?", bad, msg.ID).Error)
	require.NoError(t, db.Exec("UPDATE users SET email_hmac = NULL WHERE id = ?", stored.UploadedBy).Error)
	path := filepath.Join(dir, services.ApplicationFilesDir, stored.StoredName)
	raw, err := os.ReadFile(path)
	require.NoError(t, err)
	short := raw[:len(raw)-1]
	require.NoError(t, os.WriteFile(path, short, 0600))
	for range 2 {
		report, err := check(key)
		require.Error(t, err)
		require.NotContains(t, err.Error(), stored.StoredName)
		require.NotContains(t, err.Error(), email)
		require.NotContains(t, err.Error(), bad)
		require.EqualValues(t, 1, report.UnreadableValues)
		require.EqualValues(t, 1, report.InvalidIndexes)
		require.EqualValues(t, 1, report.UnreadableFiles)
	}
	after, err := os.ReadFile(path)
	require.NoError(t, err)
	require.True(t, bytes.Equal(short, after))
	var body string
	require.NoError(t, db.Raw("SELECT body FROM email_messages WHERE id = ?", msg.ID).Row().Scan(&body))
	require.True(t, body == bad)
}
