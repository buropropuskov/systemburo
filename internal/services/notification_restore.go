package services

import "strings"

// The restore transaction knows which features were enabled in the snapshot.
// Keep this event in the owner's inbox only. No delivery via a recovered address.
func restoredAccessMessage(f notificationEventFacts) string {
	var changes []string
	if f.HadSession {
		changes = append(changes, "Прежние сеансы завершены. На других устройствах войдите заново.")
	}
	if f.HadPersonal {
		changes = append(changes, "Личный режим отключён. Если устройством пользуетесь только вы, включите его снова в настройках уведомлений.")
	}
	if f.HadPush {
		changes = append(changes, "Push-уведомления приостановлены до повторного входа на каждом устройстве. После входа проверьте их в разделе «Мои устройства».")
	}
	return strings.Join(changes, " ")
}
