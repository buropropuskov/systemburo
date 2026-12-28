package services

import (
	"context"
	"os"

	"systemburo/internal/apperr"
	"systemburo/internal/models"
	"systemburo/internal/upload"

	"gorm.io/gorm"
)

type draftUploadKey struct {
	owner, effective int
	key              string
}

// DraftUpload binds a request to one reservation or a completed batch.
// Only the ordered IDs are kept in the operation journal.
type DraftUpload struct {
	Reservation models.ApplicationFileReservation
	Previous    []models.ApplicationFileItem
	quota       *ApplicationFileQuota
	owner       int
	command     *applicationCommand
	key         draftUploadKey
}

func (s *ApplicationFileQuota) BeginDraftUpload(ctx context.Context, owner int, count, size int64, key string, parts []upload.FileDigest, allowed []string) (*DraftUpload, error) {
	batch := &DraftUpload{quota: s, owner: owner}
	if key != "" {
		identity, ok := SessionIdentityFromContext(ctx)
		if !ok || identity.OwnerUserID <= 0 || identity.EffectiveUserID != owner {
			return nil, invalidSession()
		}
		if int64(len(parts)) != count {
			return nil, apperr.Validation("Неполный комплект файлов")
		}
		// The authenticated route has already resolved the effective user.
		// A changed type policy must not reuse an earlier validation.
		body := struct {
			Parts   []upload.FileDigest
			Allowed []string
		}{parts, allowed}
		cmd, err := newApplicationCommand(ctx, &models.User{ID: owner}, "application.files", key, body)
		if err != nil {
			return nil, err
		}
		batch.command = cmd
		// Avoid taking even a temporary second slot for simultaneous retries.
		// The persistent check still runs in the commit transaction.
		batch.key = draftUploadKey{identity.OwnerUserID, owner, key}
		if _, busy := s.uploads.LoadOrStore(batch.key, batch); busy {
			return nil, apperr.Conflict("Эти файлы уже загружаются. Дождитесь окончания загрузки.")
		}
	}
	reservation, err := s.reserveDrafts(ctx, owner, count, size, batch)
	if err != nil {
		batch.Finish()
		return nil, err
	}
	if batch.Previous == nil {
		batch.Reservation = reservation
	}
	return batch, nil
}

// Finish releases only this request's in-memory guard, never its journal entry.
func (b *DraftUpload) Finish() {
	if b.command != nil {
		b.quota.uploads.CompareAndDelete(b.key, b)
	}
}

func (b *DraftUpload) Commit(ctx context.Context, saved []upload.SavedFile) ([]models.ApplicationFileItem, error) {
	return b.quota.commitDrafts(ctx, b.owner, b.Reservation.ID, saved, b.command)
}

// Called under the same owner lock as attachment, cleanup and quota checks.
func (b *DraftUpload) replay(tx *gorm.DB, count int64) ([]models.ApplicationFileItem, error) {
	var ids []int
	found, err := b.command.lookup(tx, &ids)
	if err != nil || !found {
		return nil, err
	}
	unavailable := apperr.Conflict("Файлы из предыдущей загрузки уже недоступны. Проверьте заявку и файлы-черновики.")
	if int64(len(ids)) != count {
		return nil, unavailable
	}
	var rows []models.ApplicationFile
	if err := tx.Where("uploaded_by = ? AND application_id IS NULL AND id IN ?", b.owner, ids).Find(&rows).Error; err != nil {
		return nil, err
	}
	if len(rows) != len(ids) {
		return nil, unavailable
	}
	byID := make(map[int]models.ApplicationFileItem, len(rows))
	for _, row := range rows {
		path, err := upload.StoredPath(b.quota.root, ApplicationFilesDir, row.StoredName)
		if err != nil {
			return nil, unavailable
		}
		if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
			return nil, unavailable
		}
		byID[row.ID] = row.Item()
	}
	items := make([]models.ApplicationFileItem, len(ids))
	for i, id := range ids {
		items[i] = byID[id]
	}
	return items, nil
}
