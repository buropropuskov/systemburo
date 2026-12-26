package services

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFullPlateKey(t *testing.T) {
	for _, raw := range []string{"В 002 ВВ 799", "B002BB799", "в002Bв799", " b\t002\u00a0вВ\u202f799 "} {
		require.Equal(t, "В002ВВ799", fullPlateKey(raw), raw)
	}
	require.Equal(t, "О010ОО50", fullPlateKey("o 010 OО 50"))
	for i, letter := range "ABEKMHOPCTYX" {
		want := string([]rune("АВЕКМНОРСТУХ")[i]) + "105АВ70"
		require.Equal(t, want, fullPlateKey(string(letter)+"105AB70"))
	}
	for _, raw := range []string{
		"002", "В002ВВ", "В002ВВ7", "В002ВВ7999", "ВОО2ВВ799", "В0020В799",
		"V002VV799", "AA 1234 BC", "АБ12345", "20260401/571", "Kamaz B002BB799",
		"В002ВВ799%", strings.Repeat(" ", searchMaxQueryLen) + "В002ВВ799",
	} {
		require.Empty(t, fullPlateKey(raw), raw)
	}
}

func TestFullPlateApplicationScope(t *testing.T) {
	const viewer = 42
	center, args := centerSearchCondition("В 002 ВВ 799", true, viewer)
	global, values := applicationSearchCondition("B002BB799", viewer)
	require.Equal(t, center, global)
	require.Equal(t, args, values)
	require.Contains(t, center, "ap.application_id = a.id AND ?")
	require.Contains(t, center, fullPlateCondition("cp.car_number"))
	require.Equal(t, []interface{}{attachmentVisibility(viewer, "ap.id"), "В002ВВ799"}, args)
	require.NotContains(t, center, "application_number")
	require.NotContains(t, center, "ILIKE")
	require.NotContains(t, center, "similarity")

	cars, params := globalCarSearchCondition("b002bb799")
	require.Equal(t, fullPlateCondition("uc.number"), cars)
	require.Equal(t, []interface{}{"В002ВВ799"}, params)
	items := []SearchItem{{Type: SearchTypeCars, Title: "В 002 ВВ 799"}}
	rankItems(items, "B002BB799")
	require.Equal(t, scoreExact, items[0].Score)
}

func TestFullPlateKeepsFragmentAndTextSearch(t *testing.T) {
	reg, args := nearPlateCondition("cr.car_number", "002")
	require.NotEqual(t, "FALSE", reg)
	require.Len(t, args, 3)
	_, args = nearPlateCondition("cr.car_number", "B002BB799")
	require.Empty(t, args)
	for _, raw := range []string{"Kamaz", "Кузнецов", "Kamaz B002BB799", "AA 1234 BC"} {
		center, _ := centerSearchCondition(raw, true, 42)
		global, _ := applicationSearchCondition(raw, 42)
		require.Contains(t, center, "c2.car_brand")
		require.Contains(t, center, "e.last_name")
		require.Contains(t, global, "cr.car_brand")
		require.Contains(t, global, "e.last_name")
	}
}
