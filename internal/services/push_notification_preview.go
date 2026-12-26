package services

import (
	"context"
	"errors"
	"strings"

	"gorm.io/gorm"
	"systemburo/internal/models"
)

// Resolve only owned, server-issued events. Manual or unverified records retain
// the neutral preview. Raw notification snapshots never enter a mobile message.
func (s *pushService) storedNotificationPreview(ctx context.Context, userID, id int) (PushPayload, bool, error) {
	neutral := genericPushPayload(id)
	ns := notificationService{db: s.db}
	var row models.Notification
	err := ns.notificationMetadataQuery(ctx, userID, "all").Where("id = ?", id).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return neutral, false, nil
	}
	if err != nil {
		return neutral, false, err
	}
	kind := optionalString(row.Type)
	active, err := ns.recipientAcceptsNotifications(ctx, userID, kind)
	if err != nil || !active {
		return neutral, false, err
	}
	enabled, err := ns.notificationAllowed(ctx, userID, kind)
	if err != nil || !enabled {
		return neutral, false, err
	}
	ref, verified := decodeNotificationReference(row.ProjectionRef, row.Type)
	if !verified {
		return neutral, true, nil
	}
	rows, err := ns.projectNotifications(ctx, userID, []models.Notification{row})
	if err != nil {
		return neutral, false, err
	}
	n := rows[0]
	if optionalString(n.Title) == genericNotificationText {
		return neutral, false, nil
	}
	payload := PushPayload{NotificationID: id, Type: kind, Title: optionalString(n.Title), Message: optionalString(n.Message), URL: neutral.URL}
	if kind == NotificationTypeNewsPublished || kind == NotificationTypeDocumentPublished {
		payload.URL = "/news"
	}
	if ref.ApplicationID == 0 {
		return payload, true, nil
	}
	payload.URL = ""
	payload.ApplicationID = &ref.ApplicationID
	data := parseNotificationDataPayload(n.Data)
	number, _ := data["application_number"].(string)
	payload.backgroundBody = number
	switch kind {
	case NotificationTypeApplicationApprovalRequired, NotificationTypeApplicationPendingAcceptance:
		if ref.Variant == "" {
			var org struct{ Name string }
			q := s.db.WithContext(ctx).Table("applications a").Select("COALESCE(o.name, '') AS name").
				Joins("LEFT JOIN organizations o ON o.id = a.organization_id").Where("a.id = ?", ref.ApplicationID)
			if kind == NotificationTypeApplicationApprovalRequired {
				q = q.Where("EXISTS (SELECT 1 FROM application_responsible_users r WHERE r.application_id = a.id AND r.user_id = ? AND r.required_approval)", userID)
			} else {
				q = q.Where("EXISTS (SELECT 1 FROM application_approvers r WHERE r.user_id = ?)", userID)
			}
			err := q.Take(&org).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return neutral, false, nil
			}
			if err != nil {
				return neutral, false, err
			}
			payload.Title = "Новая заявка на согласование"
			if kind == NotificationTypeApplicationPendingAcceptance {
				payload.Title = "Новая заявка на принятие"
			}
			payload.Message = strings.TrimSpace(org.Name)
			if payload.Message != "" {
				payload.Message += " · "
			}
			payload.Message += "№ " + strings.TrimSpace(strings.TrimPrefix(number, "№"))
			payload.backgroundBody = payload.Message
		} else if kind == NotificationTypeApplicationPendingAcceptance {
			// A nonstandard variant must not inherit the feed's sender name.
			payload.Message = number
		}
	case NotificationTypeApplicationQuestion, NotificationTypeApplicationAnswer, NotificationTypeApplicationWithdrawn, NotificationTypeApplicationElementsChanged:
		// Names, conversation subjects and details about people stay in the application.
		payload.Message = number
	}
	return payload, true, nil
}
