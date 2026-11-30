package services

import (
	"context"

	"gorm.io/gorm"
)

// Export only in the test binary so external integration tests can reuse the database fixture.
func StoredPushPreviewForTest(db *gorm.DB, userID, id int) (PushPayload, bool, error) {
	return (&pushService{db: db}).storedNotificationPreview(context.Background(), userID, id)
}
