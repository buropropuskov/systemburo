package handlers_test

import (
	"testing"

	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
)

func TestSearchPostRowsByVisibleStatus(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()

	// Статус соседней таблицы может встречаться в обычном поле.
	org := "В работе"
	people := []services.TableEmployeeResponse{
		{ID: 1, Status: 1, LastName: "Шип"},
		{ID: 2, Status: 1, Organization: &org},
	}
	for _, tc := range []struct {
		query string
		want  []services.TableEmployeeResponse
	}{
		{"Активен", people},
		{"  АКТИВЕН  ", people},
		{"актив", people},
		{"Шип Активен", people[:1]},
		{"В работе", people[1:]},
	} {
		got, err := services.SearchTableEmployeeRows(t.Context(), db, people, tc.query)
		require.NoError(t, err, tc.query)
		require.Equal(t, tc.want, got, tc.query)
	}

	cars := []services.TableCarResponse{{ID: 3, Status: 1}}
	got, err := services.SearchTableCarRows(t.Context(), db, cars, "В работе")
	require.NoError(t, err)
	require.Equal(t, cars, got)
	got, err = services.SearchTableCarRows(t.Context(), db, cars, "Активен")
	require.NoError(t, err)
	require.Empty(t, got)
}
