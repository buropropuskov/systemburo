package handlers_test

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"testing"

	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestErrorSpike_CommittedCounts(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	ctx := context.Background()
	watcher := func(name string) int {
		testutil.RegisterAndLogin(t, e, name, "password123", 1, td.OrgID, td.CompanyID)
		id := getUserID(t, db, name)
		testutil.GrantPermission(t, id, services.KeyPageAdminMonitoring)
		return id
	}
	off, broken, ok := watcher("spikeoff"), watcher("spikefail"), watcher("spikeok")
	ns := services.NewNotificationService(db)
	require.NoError(t, ns.UpdatePreferences(ctx, off, []models.NotificationPreferenceItemUpdate{{TypeCode: services.NotificationTypeErrorSpike, Enabled: false}}))
	insertRequestLogs(t, db, 100, 200)
	insertRequestLogs(t, db, 20, 503)
	const cb = "test:spike_rollback"
	require.NoError(t, db.Callback().Create().After("gorm:create").Register(cb, func(tx *gorm.DB) {
		if n, yes := tx.Statement.Dest.(*models.Notification); yes && n.UserID == broken {
			_ = tx.AddError(errors.New("test rollback"))
		}
	}))
	defer db.Callback().Create().Remove(cb)
	logFile, err := os.CreateTemp(t.TempDir(), "spike-*.json")
	require.NoError(t, err)
	defer logFile.Close()
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(logFile, nil)))
	defer slog.SetDefault(before)
	svc := services.NewErrorSpikeNotifyService(db, ns, services.NewPermissionResolver(db))
	require.NoError(t, svc.CheckAndNotify(ctx))
	require.NoError(t, svc.CheckAndNotify(ctx))
	require.EqualValues(t, 0, spikeNotificationCount(t, db, off))
	require.EqualValues(t, 0, spikeNotificationCount(t, db, broken))
	require.EqualValues(t, 1, spikeNotificationCount(t, db, ok))
	var total int64
	require.NoError(t, db.Model(&models.Notification{}).Where("type = ?", services.NotificationTypeErrorSpike).Count(&total).Error)
	summaries := 0
	slog.SetDefault(before)
	snapshot, err := os.Open(logFile.Name())
	require.NoError(t, err)
	defer snapshot.Close()
	dec := json.NewDecoder(snapshot)
	for dec.More() {
		var row map[string]any
		require.NoError(t, dec.Decode(&row))
		if row["msg"] != "всплеск серверных ошибок" {
			continue
		}
		summaries++
		require.EqualValues(t, total+2, row["recipients"])
		require.EqualValues(t, total, row["created"])
		require.EqualValues(t, 1, row["failed"])
		require.EqualValues(t, 1, row["disabled"])
		for _, key := range []string{"unavailable", "grouped", "skipped"} {
			require.EqualValues(t, 0, row[key])
		}
	}
	require.Equal(t, 1, summaries)
}

func TestErrorSpike_WriteResults(t *testing.T) {
	e, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	td := testutil.SeedTestData(t, db)
	ctx := context.Background()
	testutil.RegisterAndLogin(t, e, "spikeresults", "password123", 1, td.OrgID, td.CompanyID)
	id := getUserID(t, db, "spikeresults")
	testutil.GrantPermission(t, id, services.KeyPageAdminMonitoring)
	ns := services.NewNotificationService(db)
	payload := "{\"application_id\":123}"
	write := func(want services.NotificationWriteResult) {
		t.Helper()
		got, err := ns.CreateForUserWithResult(ctx, id, services.NotificationTypeErrorSpike, "test", "test", &payload)
		require.NoError(t, err)
		require.Equal(t, want, got)
	}
	// Synthetic application reference exercises the shared grouping path.
	write(services.NotificationCreated)
	write(services.NotificationGrouped)
	require.NoError(t, db.Model(&models.User{}).Where("id = ?", id).Update("is_active", false).Error)
	write(services.NotificationUnavailable)
	require.EqualValues(t, 1, spikeNotificationCount(t, db, id))
}
