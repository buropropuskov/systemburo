package services

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// Только полный российский номер легкового автомобиля. В числовых позициях
// сохраняем нули: normalize.Plate предназначен для другого вида сравнения.
const (
	plateLatin    = "ABEKMHOPCTYX"
	plateCyrillic = "АВЕКМНОРСТУХ"
	plateSpaces   = " \t\r\n\u00a0\u202f"
)

var fullPlatePattern = regexp.MustCompile("^[" + plateCyrillic + "][0-9]{3}[" + plateCyrillic + "]{2}[0-9]{2,3}$")

func fullPlateKey(raw string) string {
	if len(raw) < 8 || utf8.RuneCountInString(raw) > searchMaxQueryLen {
		return ""
	}
	key := strings.Map(func(r rune) rune {
		if strings.ContainsRune(plateSpaces, r) {
			return -1
		}
		if i := strings.IndexRune(plateLatin, r); i >= 0 {
			return []rune(plateCyrillic)[i]
		}
		return r
	}, strings.ToUpper(raw))
	if !fullPlatePattern.MatchString(key) {
		return ""
	}
	return key
}

// Последние символы в первом наборе translate удаляются. Явная таблица
// обеих раскладок и регистров не зависит от локали PostgreSQL.
// col задаётся только кодом; ключ передаётся параметром.
func fullPlateCondition(col string) string {
	from := plateLatin + strings.ToLower(plateLatin+plateCyrillic) + plateSpaces
	return "translate(" + col + ", '" + from + "', '" + strings.Repeat(plateCyrillic, 3) + "') = ?"
}

func visibleFullPlate(key string, viewerID int) (string, []interface{}) {
	return "EXISTS (SELECT 1 FROM attachments ap JOIN cars cp ON cp.attachment_id = ap.id WHERE ap.application_id = a.id AND ? AND " + fullPlateCondition("cp.car_number") + ")",
		[]interface{}{attachmentVisibility(viewerID, "ap.id"), key}
}
