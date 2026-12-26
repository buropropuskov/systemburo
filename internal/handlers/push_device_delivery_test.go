package handlers_test

import (
	"context"
	"net/http"
	"sync/atomic"
	"testing"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/stretchr/testify/require"
	"systemburo/internal/models"
	"systemburo/internal/services"
	"systemburo/internal/testutil"
)

func TestPushDeliveryRequiresBindingAndIgnoresStaleResponse(t *testing.T) {
	_, db, cleanup := testutil.SetupTestApp(t)
	defer cleanup()
	testutil.CleanDB(t, db)
	user := seedPushUser(t, db, testutil.SeedTestData(t, db), "device_receiver")
	p256dh, auth := fakeSubscriberKeys(t)
	legacy := models.PushSubscription{UserID: user, Endpoint: "http://127.0.0.1/old", P256dh: p256dh, Auth: auth}
	require.NoError(t, db.Create(&legacy).Error)
	var calls atomic.Int32
	priv, pub, err := webpush.GenerateVAPIDKeys()
	require.NoError(t, err)
	svc := services.NewPushService(db, pub, priv, testPushSubject, services.WithPushLocalEndpoints(), services.WithPushSyncSend(),
		services.WithPushHTTPClient(queueAsyncHTTPClient(func(req *http.Request) (*http.Response, error) {
			calls.Add(1)
			require.Equal(t, "/current", req.URL.Path)
			// A response for the old version arrives after a fresh binding.
			require.NoError(t, db.Model(&models.PushSubscription{}).Where("endpoint = ?", req.URL.String()).Update("binding_version", "replacement").Error)
			return pushQueueResponse(http.StatusGone), nil
		})))
	defer svc.Shutdown(context.Background())
	send := func() { svc.Send(context.Background(), user, services.PushPayload{Title: "Проверка"}) }
	send()
	require.Zero(t, calls.Load())
	seedSubscription(t, db, user, "http://127.0.0.1/current")
	send()
	require.EqualValues(t, 1, calls.Load())
	var current models.PushSubscription
	require.NoError(t, db.Where("binding_version = ?", "replacement").First(&current).Error)
	send()
	require.EqualValues(t, 1, calls.Load())
}
