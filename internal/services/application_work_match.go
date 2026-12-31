package services

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"systemburo/internal/normalize"

	"gorm.io/gorm/clause"
)

// Словарь действует только для названия работы. У вариантов запроса должны
// совпадать формы объекта, но само по себе упоминание объекта не заменяет действие.
var workFamilies = []struct {
	pattern *regexp.Regexp
	query   string
}{
	{regexp.MustCompile(`^(выход|доступ)(а|у|ом|е|ы|ов|ам|ами|ах)?$`), "выход|доступ"},
	{regexp.MustCompile(`^(крыш|кровл)(а|я|и|е|у|ю|ей|ам|ям|ами|ями|ах|ях)?$`), "крыша|кровля"},
	{regexp.MustCompile(`^о?чистк(а|и|е|у|ой|ам|ами|ах)$`), "чистка|очистка"},
	{regexp.MustCompile(`^замен(а|ы|е|у|ой|ам|ами|ах)$`), "замена"},
	// В словаре PostgreSQL «вентканал» и «вентканалы» дают разные основы.
	{regexp.MustCompile(`^(вентиляци(я|и|ю|ей|й)|вытяжк(а|и|е|у|ой)|(вентканал|воздуховод)(а|у|ом|е|ы|ов|ам|ами|ах)?)$`), "вентиляция|вентканал|вентканалы|вытяжка|воздуховод"},
	{regexp.MustCompile(`^жироуловител(ь|я|ю|ем|е|и|ей|ям|ями|ях)$`), "жироуловитель"},
}

func workFamily(word string) string {
	for _, family := range workFamilies {
		if family.pattern.MatchString(word) {
			return family.query
		}
	}
	return ""
}

func normalizeWorkQuery(raw string) string {
	parts := strings.FieldsFunc(strings.ToLower(raw), func(r rune) bool {
		return unicode.IsSpace(r) || strings.ContainsRune("-‐‑‒–—−", r)
	})
	return strings.NewReplacer("ё", "е", "жиро уловител", "жироуловител", "вент канал", "вентканал").Replace(strings.Join(parts, " "))
}

// expr — статическое выражение из вызывающего кода для ОДНОГО вложения.
// Все слова и варианты запроса передаются параметрами. В режиме similar
// возвращаем надмножество, разность с обычным поиском требует проверки.
func centerWorkMatch(raw string, mode string, expr string, similar bool) clause.Expr {
	text := normalizeWorkQuery(raw)
	if strings.Trim(text, ",; ") == "" {
		return clause.Expr{SQL: "TRUE"}
	}
	// Пробелы и дефисы эквивалентны. strpos не придаёт специального смысла
	// символам %, _ и обратной косой черте даже в точной фразе.
	title := `replace(replace(regexp_replace(replace(lower(coalesce(` + expr + `, '')), 'ё', 'е'),
		'[[:space:]‐‑‒–—−-]+', ' ', 'g'), 'жиро уловител', 'жироуловител'), 'вент канал', 'вентканал')`
	if mode == "exact" {
		return clause.Expr{SQL: "(strpos(" + title + ", ?) > 0)", Vars: []any{text}}
	}

	var groups []string
	var args []any
	var sharedColumns []string
	var sharedArgs []any
	shared := make(map[string]string)
	budget := searchMaxWords
	if !similar || mode == "exclude" {
		budget = 0
		similar = false
	}
	for _, group := range strings.FieldsFunc(text, func(r rune) bool { return r == ',' || r == ';' }) {
		group = strings.TrimSpace(group)
		if group == "" {
			continue
		}
		terms := workTerms(group, similar)
		if len(terms) == 0 {
			groups = append(groups, "strpos(wm.title, ?) > 0")
			args = append(args, group)
			continue
		}
		var conditions []string
		for _, term := range terms {
			part := "wm.words @@ to_tsquery('pg_catalog.russian', ?)"
			args = append(args, term.query)
			for _, word := range term.words {
				if column, ok := shared[word]; ok {
					part = "(" + part + " OR wm." + column + ")"
					continue
				}
				if budget == 0 || utf8.RuneCountInString(word) < 5 || strings.ContainsFunc(word, unicode.IsDigit) {
					continue
				}
				budget--
				// В разных темах может повторяться одно действие. Вычисляем
				// сходство один раз, сохраняя лимит и для следующих объектов.
				if strings.Count(text, word) > 1 {
					column := "similar" + strconv.Itoa(len(shared))
					shared[word] = column
					sharedColumns = append(sharedColumns, "strict_word_similarity(?, left(s.title, 512)) >= 0.50 AS "+column)
					sharedArgs = append(sharedArgs, word)
					part = "(" + part + " OR wm." + column + ")"
				} else {
					part = "(" + part + " OR strict_word_similarity(?, left(wm.title, 512)) >= 0.50)"
					args = append(args, word)
				}
			}
			conditions = append(conditions, part)
		}
		groups = append(groups, "("+strings.Join(conditions, " AND ")+")")
	}
	join := " OR "
	if mode == "all" {
		join = " AND "
	}
	source := "SELECT " + title + " AS title OFFSET 0"
	if !similar {
		// В автоматическую выборку берём тему целиком в одном предложении.
		// Разные темы могут быть в разных предложениях одного вложения.
		// Отмена и «не» оставляют предложение на проверку, «без» сохраняет работу
		// перед оговоркой («чистка вентканала без замены фильтра»).
		// Для похожих совпадений по-прежнему проверяем полное название.
		source = `SELECT regexp_replace(fragment, '\mбез\M.*', '') AS title
			FROM unnest(regexp_split_to_array(` + title + `, '[.!;\x3f…]+')) AS parts(fragment)
			WHERE fragment !~ '\m(не|отмена|отменен[аоы]{0,1}|отмененн(ый|ая|ое|ые)|отменил[аои]{0,1}|отменя(ет|ют)ся)\M' OFFSET 0`
		for i, condition := range groups {
			groups[i] = "COALESCE(bool_or(" + condition + "), FALSE)"
		}
	}
	// OFFSET 0 оставляет разбор каждого фрагмента один раз для всех тем.
	fields := "s.title, to_tsvector('pg_catalog.russian', s.title) AS words"
	if len(sharedColumns) > 0 {
		fields += ", " + strings.Join(sharedColumns, ", ")
		args = append(args, sharedArgs...)
	}
	sql := "(SELECT " + strings.Join(groups, join) + `
		FROM (SELECT ` + fields + `
			FROM (` + source + `) s OFFSET 0) wm)`
	if mode == "exclude" {
		sql = "NOT " + sql
	}
	return clause.Expr{SQL: sql, Vars: args}
}

type workTerm struct {
	words []string
	query string
}

func alternativeActions(left, right string) bool {
	return left == "чистка|очистка" && right == "замена" ||
		left == "замена" && right == "чистка|очистка"
}

// В запросах «чистка или замена жироуловителя» и «чистка жироуловителя
// или замена» объект остаётся обязательным для каждого варианта.
func workTerms(group string, similar bool) []workTerm {
	if strings.ContainsAny(group, "%_\\") {
		return nil
	}
	tokens := strings.FieldsFunc(group, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
	var terms []workTerm
	var alternative, roof, grease bool
	for i, word := range tokens {
		switch word {
		case "и", "на", "в", "для", "с", "к", "по", "из", "над", "под", "при", "от":
			continue
		case "или":
			alternative = len(terms) != 0
			continue
		}
		query := workFamily(word)
		roof = roof || query == "крыша|кровля"
		grease = grease || query == "жироуловитель"
		if query == "" {
			query = word
			if similar {
				if other := workFamily(normalize.SwitchLayout(word)); other != "" {
					query += "|" + other
				}
			}
		}
		if alternative {
			target := len(terms) - 1
			if i == len(tokens)-1 && alternativeActions(terms[0].query, query) {
				target = 0
			}
			terms[target].query += "|" + query
			terms[target].words = append(terms[target].words, word)
			alternative = false
		} else {
			terms = append(terms, workTerm{words: []string{word}, query: query})
		}
	}
	if similar {
		for i, t := range terms {
			switch {
			case roof && t.query == "выход|доступ":
				terms[i].query += "|осмотр"
			case grease && (t.query == "замена" || strings.Contains(t.query, "чистка|очистка")):
				terms[i].query += "|обслуживание"
			case t.query == "жироуловитель":
				terms[i].query += "|жироловка"
			}
		}
	}
	return terms
}
