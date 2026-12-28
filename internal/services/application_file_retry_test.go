package services_test

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/upload"

	"github.com/stretchr/testify/require"
)

func TestDraftUpload_ConcurrentOwnerAndMissingFile(t *testing.T) {
	w := draftQuotaWorld(t, 3, 100)
	key := fmt.Sprintf("v1.%d.0123456789abcdef0123456789abcdef", time.Now().UnixMilli())
	begin := func(owner int) (*services.DraftUpload, error) {
		ctx := services.WithSessionIdentity(t.Context(), models.SessionIdentity{OwnerUserID: owner, EffectiveUserID: 10001})
		return w.quota.BeginDraftUpload(ctx, 10001, 1, 1, key, []upload.FileDigest{{Name: []byte("one.pdf"), Hash: []byte{1}}}, nil)
	}
	first, err := begin(10001)
	require.NoError(t, err)
	defer first.Finish()
	_, err = begin(10001)
	quotaStatus(t, err, 409)
	usage, err := w.quota.Usage(t.Context(), 10001)
	require.NoError(t, err)
	require.EqualValues(t, 1, usage.ReservedCount)
	name, err := w.quota.PrepareReservedFile(t.Context(), 10001, first.Reservation.ID, 1, ".pdf")
	require.NoError(t, err)
	path := filepath.Join(w.root, services.ApplicationFilesDir, name)
	require.NoError(t, os.WriteFile(path, []byte{1}, 0600))
	w.quota.FinishWriting(first.Reservation.ID)
	items, err := first.Commit(t.Context(), []upload.SavedFile{{StoredName: name, FileName: "one.pdf", Size: 1}})
	require.NoError(t, err)
	first.Finish()
	other, err := begin(10002)
	require.NoError(t, err)
	require.Nil(t, other.Previous)
	w.quota.FinishWriting(other.Reservation.ID)
	require.NoError(t, w.quota.AbortReservation(t.Context(), 10001, other.Reservation.ID))
	other.Finish()
	repeat, err := begin(10001)
	require.NoError(t, err)
	require.Len(t, repeat.Previous, 1)
	require.Equal(t, items[0].ID, repeat.Previous[0].ID)
	repeat.Finish()
	require.NoError(t, os.Remove(path))
	_, err = begin(10001)
	quotaStatus(t, err, 409)
}
