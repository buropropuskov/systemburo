package handlers_test

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"systemburo/internal/entityarchive"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"
)

func TestApplicationRetention_ContactsWithoutEmployees(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)

	ctx := context.Background()
	cutoff := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	old := cutoff.Add(-time.Hour)
	org := models.Organization{Name: "Тест сроков"}
	require.NoError(t, db.Create(&org).Error)
	user := models.User{Username: "retention-test", OrganizationID: &org.ID}
	require.NoError(t, db.Create(&user).Error)

	// Ни у одной заявки нет сотрудников. Для завершения и отзыва дата
	// подачи намеренно раньше, чтобы проверить приоритет опорной даты.
	add := func(number, status string, at time.Time, name, phone *string) int {
		t.Helper()
		app := models.Application{
			OrganizationID: org.ID, SenderUserID: user.ID, ApplicationNumber: &number,
			Status: &status, SendingDatetime: &old, InitiatorName: name, ContactPhone: phone,
		}
		switch status {
		case "Завершено":
			app.CompletedAt = &at
		case "Отозвана":
			app.WithdrawnAt = &at
		}
		require.NoError(t, db.Create(&app).Error)
		return app.ID
	}
	name, phone, blank := "Учебный инициатор", "0000000000", "   "
	withName := add("01", "Завершено", old, &name, nil)
	withPhone := add("02", "Отозвана", old, nil, &phone)
	withBoth := add("03", "Отказано", old, &name, &phone)
	edge := add("04", "Завершено", cutoff, &name, nil)
	add("05", "Отозвана", cutoff.Add(time.Hour), nil, &phone)
	add("06", "В обработке", old, &name, &phone)
	add("07", "Завершено", old, nil, nil)
	add("08", "Завершено", old, &blank, nil)

	found, err := entityarchive.FindApplicationsForRetention(ctx, db, cutoff, 100)
	require.NoError(t, err)
	var ids []int
	for _, c := range found {
		ids = append(ids, c.ID)
	}
	require.ElementsMatch(t, []int{withName, withPhone, withBoth}, ids)

	check := func(id int, wantName, wantPhone *string) {
		t.Helper()
		var app models.Application
		require.NoError(t, db.First(&app, id).Error)
		require.Equal(t, wantName, app.InitiatorName)
		require.Equal(t, wantPhone, app.ContactPhone)
	}
	recorder := services.NewAuditRecorder(db)
	sweep := func(apply bool) entityarchive.RetentionSweepResult {
		t.Helper()
		res, err := entityarchive.SweepApplicationRetention(ctx, db, recorder, entityarchive.FilePaths{}, cutoff, 100, apply)
		require.NoError(t, err)
		return res
	}
	dry := sweep(false)
	require.Equal(t, 3, dry.Checked)
	require.Zero(t, dry.Applied)
	check(withBoth, &name, &phone)
	require.Empty(t, destructionRecords(t, db))

	require.Equal(t, 3, sweep(true).Applied)
	for _, id := range ids {
		check(id, nil, nil)
	}
	check(edge, &name, nil)
	require.Zero(t, sweep(true).Checked)
	require.Len(t, destructionRecords(t, db), 3)

	// Из старой копии вернулся только контакт. Журнал должен увидеть его
	// даже без сотрудников, а повтор не должен плодить свидетельства.
	require.NoError(t, db.Model(&models.Application{}).Where("id = ?", withName).Update("initiator_name", name).Error)
	replay := func(apply bool) int {
		t.Helper()
		result, err := entityarchive.ReplayDestructions(ctx, db, recorder, entityarchive.FilePaths{}, apply)
		require.NoError(t, err)
		require.Zero(t, result.Failed)
		require.Zero(t, result.Manual)
		return result.Applied
	}
	require.Equal(t, 1, replay(false))
	check(withName, &name, nil)
	require.Equal(t, 1, replay(true))
	check(withName, nil, nil)
	require.Zero(t, replay(true))
	require.Len(t, destructionRecords(t, db), 3)
}
