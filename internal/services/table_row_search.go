package services

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"unicode/utf8"

	"gorm.io/gorm"
)

// Compare only the fields already visible on the selected post. Using ordinality
// preserves its normal row order within each group of search results.
func searchTableRows[T any](ctx context.Context, db *gorm.DB, rows []T, raw, fields, plate string, mark func(*T)) ([]T, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(rows) == 0 {
		return rows, nil
	}
	if utf8.RuneCountInString(raw) > searchMaxQueryLen {
		return []T{}, nil
	}
	payload, err := json.Marshal(rows)
	if err != nil {
		return nil, err
	}
	var cond string
	var args []interface{}
	if number := fullApplicationNumber(raw); number != "" {
		cond, args = exactApplicationNumber("(r->>'application_number')", number)
	} else if key := fullPlateKey(raw); plate != "" && key != "" {
		cond, args = fullPlateCondition(plate), []interface{}{key}
	} else {
		cols := strings.Split(fields, "|")
		cond, args = wordSearchCondition(cols, cols, raw, false)
	}
	near, nearArgs := "FALSE", []interface{}{}
	if plate != "" {
		near, nearArgs = nearPlateCondition(plate, raw)
	}
	var hits []struct {
		Pos     int
		Similar bool
	}
	query := "SELECT pos, NOT COALESCE(matches, FALSE) AS similar FROM (SELECT pos, (" + cond + ") AS matches, (" + near + ") AS near_match FROM jsonb_array_elements(?::jsonb) WITH ORDINALITY AS src(r,pos)) found WHERE matches OR near_match ORDER BY matches DESC NULLS LAST, pos"
	args = append(args, nearArgs...)
	args = append(args, string(payload))
	if err := db.WithContext(ctx).Raw(query, args...).Scan(&hits).Error; err != nil {
		return nil, fmt.Errorf("search visible post rows: %w", err)
	}
	out := make([]T, 0, len(hits))
	for _, hit := range hits {
		row := rows[hit.Pos-1]
		if hit.Similar && mark != nil {
			mark(&row)
		}
		out = append(out, row)
	}
	return out, nil
}

const tableSearchFields = "r->>'organization'|r->>'company'|r->>'application_number'|r->>'entry_date_to'|to_char(NULLIF(r->>'entry_date_to','')::date,'DD.MM.YYYY')"

func SearchTableCarRows(ctx context.Context, db *gorm.DB, rows []TableCarResponse, raw string) ([]TableCarResponse, error) {
	const fields = tableSearchFields + "|'В работе'::text|r->>'car_number'|replace(r->>'car_number',' ','')|r->>'car_brand'|r->>'unload_place'|r->>'unload_places'|r->>'entry_time_from'|r->>'entry_time_to'"
	return searchTableRows(ctx, db, rows, raw, fields, "r->>'car_number'", func(row *TableCarResponse) { row.SimilarPlate = true })
}

func SearchTableEmployeeRows(ctx context.Context, db *gorm.DB, rows []TableEmployeeResponse, raw string) ([]TableEmployeeResponse, error) {
	const fields = tableSearchFields + "|'Активен'::text|r->>'last_name'|r->>'first_name'|r->>'middle_name'|r->>'pass_time'"
	return searchTableRows(ctx, db, rows, raw, fields, "", nil)
}
