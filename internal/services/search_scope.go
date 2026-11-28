package services

import (
	"context"
	"fmt"
	"strings"
	"unicode/utf8"

	"systemburo/internal/normalize"

	"gorm.io/gorm"
)

// applyRegistryScope использует те же права разделов и условия владения,
// что списки реестров. Права запроса уже разрешены до вызова провайдера.
func applyRegistryScope(q *gorm.DB, alias string, req searchRequest) *gorm.DB {
	scope := newRegistryReadScope(req.Perms, req.UserID, req.OrgID, req.CompanyID)
	if scope.allSystem {
		return q
	}
	return scope.apply(q, alias, "all")
}

// matchRankExpr возвращает выражение ступени совпадения для сортировки: точное
// совпадение колонки с запросом, затем совпадение с начала, затем всё остальное.
// Ожидает два аргумента-плейсхолдера с сырым запросом.
//
// Выражение идёт в SELECT под именем match_rank, а не прямо в ORDER BY, и это
// существенно: gorm не подставляет аргументы в Order, из-за чего условие тихо теряется
// вместе со всей сортировкой -- выдача приезжала в порядке физического чтения таблицы,
// то есть от самых старых записей, и обрезка по лимиту выбрасывала как раз свежие.
func matchRankExpr(col string) string {
	return matchRankExprAny(col)
}

// matchRankExprAny -- та же ступень, но по нескольким колонкам сразу: берём лучшую из
// них. Нужно там, где запись узнают не единственным способом: учётную запись ищут и по
// фамилии, и по логину, и набравший логин целиком ждёт эту запись первой, а не под
// однофамильцами.
//
// Каждая колонка требует двух аргументов (точное равенство и префикс) в порядке
// перечисления - вызывающий передаёт запрос столько раз, сколько колонок, дважды.
func matchRankExprAny(cols ...string) string {
	parts := make([]string, 0, len(cols))
	for _, col := range cols {
		parts = append(parts, `CASE
		WHEN LOWER(TRIM(COALESCE(`+col+`, ''))) = LOWER(TRIM(?)) THEN 0
		WHEN LOWER(COALESCE(`+col+`, '')) LIKE LOWER(?) || '%' THEN 1
		ELSE 2 END`)
	}
	if len(parts) == 1 {
		return parts[0] + " AS match_rank"
	}
	return "LEAST(" + strings.Join(parts, ", ") + ") AS match_rank"
}

// searchMaxWords -- сколько слов запроса учитывать. Каждое слово добавляет свой блок
// условий, а осмысленный запрос длиннее шести слов в этой системе не встречается.
const searchMaxWords = 6

// buildSearchVariantsFor -- варианты запроса для сквозного поиска.
//
// Отличается от buildSearchVariants (application_helpers.go) тем, что не добавляет
// заведомо бесполезные варианты: каждый лишний вариант умножается на число колонок
// раздела и превращается в отдельное ILIKE-условие.
//
//   - раскладка добавляется всегда: она ловит реальную ошибку ввода в обе стороны
//     (набрал "Hjujktd" вместо "Роголев" и наоборот для номеров и марок);
//   - normalize.Plate добавляется только для запросов с цифрами. Он приводит строку к
//     верхнему регистру и удаляет пробелы -- для ФИО это даёт либо дубль (ILIKE
//     регистронезависим), либо склейку "ИВАНПЕТРОВ", которая не встречается в данных.
//     Смысл он имеет для госномеров, а те всегда с цифрами;
//   - дедупликация идёт по нижнему регистру, тогда как buildSearchVariants сравнивает
//     точные строки и оставляет пару "Роголев"/"РОГОЛЕВ" целиком.
//
// buildSearchVariants не трогаем: у него другие потребители (Центр заявок, реестры,
// доступные вложения), и смена их семантики в объём сквозного поиска не входит.
func buildSearchVariantsFor(raw string) []string {
	variants := make([]string, 0, 8)
	seen := make(map[string]struct{}, 8)
	add := func(v string) {
		v = strings.TrimSpace(v)
		if v == "" {
			return
		}
		key := strings.ToLower(v)
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		variants = append(variants, v)
	}

	add(raw)
	add(normalize.SwitchLayout(raw))
	// Транслитерация (#2414): одно и то же название пишут буквами двух алфавитов, и
	// человек ищет тем, которое знает. Дальше варианты уходят и в точное вхождение,
	// и в нечёткое сравнение - опечатка ловится триграммами уже поверх «tratoria».
	for _, v := range normalize.Translit(raw) {
		add(v)
	}
	if strings.ContainsAny(raw, "0123456789") {
		add(normalize.Plate(raw))
	}
	return variants
}

// Порог нечёткого сравнения. Тот же, что у поиска сотрудников в Центре заявок.
//
// Поднят с 0.3 до 0.35 по замеру на живых данных (#2414): на 0.3 запрос «Траттория»
// вместе с нужной записью тянул «Трактор», и владелец справедливо назвал это бредом.
// Замеры strict_word_similarity разделяются чисто:
//
//	шум:    траттория/Трактор 0.286, тратория/Трактор 0.308, кузнецов/Кузьмин 0.214
//	нужное: ивонов/Иванов 0.400, рогалев/Роголев 0.455, смрнов/Смирнов 0.500,
//	        sergev/Sergeev 0.667, tratoria/La Trattoria 0.727
//
// 0.35 стоит посередине разрыва: весь шум ниже, все настоящие опечатки выше. Ниже
// начинают проходить общие триграммы («арбуз» к «Карбышев»), выше — перестают
// ловиться опечатки в короткой фамилии (ближайшая, «ивонов», даёт ровно 0.400).
const searchTrigramThreshold = "0.35"

// searchFuzzyMinWordLen -- короче этого слова нечётко не сравниваем. На трёх символах
// почти любая пара слов оказывается «похожей», и выдача превращается в шум; точное
// вхождение для таких фрагментов и так работает.
const searchFuzzyMinWordLen = 4

// withTrigramThreshold выполняет fn в транзакции с выставленным порогом нечёткого
// сравнения.
//
// Порог задаётся через SET LOCAL, а не глобальной настройкой базы: настройка на уровне
// базы не подействует на уже открытые соединения пула, поэтому сразу после развёртывания
// поиск вёл бы себя по-разному в зависимости от того, какое соединение достанется
// запросу. Транзакция на чтение стоит доли миллисекунды и даёт предсказуемость.
func withTrigramThreshold(ctx context.Context, db *gorm.DB, fn func(tx *gorm.DB) error) error {
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL pg_trgm.strict_word_similarity_threshold = " + searchTrigramThreshold).Error; err != nil {
			return fmt.Errorf("выставить порог нечёткого поиска: %w", err)
		}
		return fn(tx)
	})
}

func searchCondition(cols []string, raw string) (string, []interface{}) {
	return searchConditionFuzzyIn(cols, cols, raw)
}

// searchConditionFuzzyIn -- то же, но нечётко сравнивается только часть колонок.
//
// Нужно длинным текстовым полям: тело письма к заявке, полный текст новости, текст
// обращения. Оператор %>> просматривает значение целиком, и на письме в 70 килобайт
// одно такое сравнение стоит дороже всего остального запроса вместе взятого -- на
// стенде поиск по заявкам из-за него не укладывался в свой бюджет 800 мс (1123 мс) и
// стабильно попадал в degraded с "Не удалось опросить: Заявки".
//
// Потери смысла нет: в длинном тексте ищут точный фрагмент, а не приблизительный. У
// коротких полей -- номера, фамилии, названия -- нечёткое сравнение остаётся.
func searchConditionFuzzyIn(cols, fuzzyCols []string, raw string) (string, []interface{}) {
	return wordSearchCondition(cols, fuzzyCols, raw, true)
}

var searchEscaper = strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`)

// wordSearchCondition requires every word to match. Non-indexed readers use an
// explicit threshold so their result is independent of the pooled connection.
func wordSearchCondition(cols, fuzzyCols []string, raw string, indexed bool) (string, []interface{}) {
	words := strings.Fields(raw)
	if len(words) == 0 || utf8.RuneCountInString(raw) > searchMaxQueryLen {
		return "FALSE", nil
	}
	var clauses []string
	var args []interface{}
	for index, word := range words {
		forms := buildSearchVariantsFor(word)
		literal := make([]string, len(forms))
		for i, form := range forms {
			literal[i] = searchEscaper.Replace(form)
		}
		exact, values := ilikePatternsArgs(cols, literal)
		parts := []string{exact}
		args = append(args, values...)
		if index < searchMaxWords && utf8.RuneCountInString(word) >= searchFuzzyMinWordLen {
			for _, col := range fuzzyCols {
				for _, form := range forms {
					if indexed {
						parts = append(parts, col+" %>> ?")
					} else {
						parts = append(parts, "strict_word_similarity(?, "+col+") >= "+searchTrigramThreshold)
					}
					args = append(args, form)
				}
			}
		}
		clauses = append(clauses, "("+strings.Join(parts, " OR ")+")")
	}
	return strings.Join(clauses, " AND "), args
}

// Match a single mistyped digit in the three-digit vehicle serial, excluding
// the region code. Only fixed SQL field expressions are supplied by callers.
func searchWithNearPlate(cond string, args []interface{}, plate, raw string) (string, []interface{}, string, []interface{}) {
	near, nearArgs := nearPlateCondition(plate, raw)
	if len(nearArgs) == 0 {
		return cond, args, "FALSE", nil
	}
	return "("+cond+") OR "+near, append(append([]interface{}{}, args...), nearArgs...), "NOT COALESCE(("+cond+"), FALSE)", args
}

func nearPlateCondition(col, raw string) (string, []interface{}) {
	if len(raw) != 3 || strings.Trim(raw, "0123456789") != "" {
		return "FALSE", nil
	}
	parts := make([]string, 0, 3)
	args := make([]interface{}, 0, 3)
	for i := range raw {
		pattern := raw[:i]+"[0-9]"+raw[i+1:]
		parts = append(parts, "upper(replace("+col+", ' ', '')) ~ ?")
		args = append(args, "^[А-ЯA-Z]"+pattern+"[А-ЯA-Z]{2}[0-9]{2,3}$")
	}
	return "("+strings.Join(parts, " OR ")+")", args
}
