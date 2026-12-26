package services

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// Формат счётчика заявок, включая старые выгрузки без «№» и с короткой
// серией. Храним обе части как текст: 01 и 001 — разные номера.
var applicationNumberPattern = regexp.MustCompile(`^[0-9]{8}/[0-9]{1,39}$`)

func fullApplicationNumber(raw string) string {
	if len(raw) < 10 || utf8.RuneCountInString(raw) > searchMaxQueryLen {
		return ""
	}
	key := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(raw), "№"))
	if !applicationNumberPattern.MatchString(key) {
		return ""
	}
	return key
}

// Сравниваем номер целиком. В параметр попадают только цифры и разделитель
// проверенного ключа. Оператор ~ оставляет доступным индекс по исходному полю.
func exactApplicationNumber(column, key string) (string, []interface{}) {
	const spaces = "[[:space:]\u00a0\u202f]*"
	return column + " ~ ?", []interface{}{"^" + spaces + "(№" + spaces + ")?" + key + spaces + "$"}
}
