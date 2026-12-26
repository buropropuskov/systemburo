package services

import (
	"fmt"
	"strings"
	"testing"
)

func TestDeviceAccessResetIncludesOnlyAffectedOptions(t *testing.T) {
	const kind = NotificationTypeDeviceAccessReset
	meta, ok := NotificationTypeMeta(kind)
	if !ok || !meta.Mandatory || !meta.HiddenInSettings || meta.Aggregatable || meta.Category != NotificationCategorySecurity {
		t.Fatal("restore notice must be a personal security event")
	}
	for mask := 0; mask < 8; mask++ {
		raw := fmt.Sprintf(`{"v":1,"type":"device_access_reset","facts":{"had_session":%t,"had_personal":%t,"had_push":%t}}`, mask&1 != 0, mask&2 != 0, mask&4 != 0)
		code := kind
		ref, valid := decodeNotificationReference(&raw, &code)
		if valid != (mask != 0) {
			t.Fatalf("invalid restore event eligibility %d", mask)
		}
		body := restoredAccessMessage(ref.Facts)
		for bit, part := range []string{"Прежние сеансы", "Личный режим", "Push-уведомления"} {
			if strings.Contains(body, part) != (mask&(1<<bit) != 0) {
				t.Fatalf("wrong section %q in %d", part, mask)
			}
		}
	}
}
