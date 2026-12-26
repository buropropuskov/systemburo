package services

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"systemburo/internal/apperr"
	"systemburo/internal/models"

	webpush "github.com/SherClockHolmes/webpush-go"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Web Push (#974): доставка уведомлений в браузер, пока вкладка системы закрыта, поверх
// уже записанной в БД и опубликованной в реальном времени ленты (notification_service.go).

// pushSubscriptionFailureLimit -- после скольких подряд неудачных попыток доставки
// подписка считается мёртвой и удаляется, даже если push-сервис ни разу явно не ответил
// 404/410 (сеть, таймаут, 5xx). Порог с запасом от разовых сбоев push-сервиса
// (недоступность на пару минут не должна отписывать человека), но не даёт мёртвой строке
// копиться вечно: при рассылке на события заявок это около недели-двух активности.
const pushSubscriptionFailureLimit = 10

// pushPayloadMaxMessageLen -- предел длины текста в payload push-уведомления, в рунах.
// У push-сервисов есть потолок размера зашифрованного сообщения (webpush.MaxRecordSize
// = 4096 байт), заголовок и служебные поля payload съедают часть бюджета, поэтому текст
// обрезаем с запасом, а не пытаемся угадать точный лимит после шифрования.
const pushPayloadMaxMessageLen = 500

// pushPayloadMaxTitleLen -- предел длины заголовка, в рунах, отдельно от message.
// Заголовки уведомлений в каталоге - короткие человеческие подписи ("Заявка на
// согласование", "Изменился статус заявки"), обычно до полусотни символов, поэтому 100
// - щедрый запас. Обрезаем ЯВНО здесь, а не полагаемся на то, что notifications.title
// в БД varchar(255): это ограничение схемы для ленты уведомлений в интерфейсе, а не
// договорённость с push-сервисом - удобный побочный эффект, а не гарантия.
const pushPayloadMaxTitleLen = 100

// PushSendTimeout -- таймаут одной отправки в push-сервис. Рассылка идёт вне основного
// пути (см. Send), но не должна виснуть вечно, если сервис не отвечает.
const PushSendTimeout = 10 * time.Second

// The provider and the preview endpoint share the same short validity window.
const pushMessageTTLSeconds = 10 * 60

// pushMessageUrgency -- заголовок Urgency (RFC 8030): при какой степени экономии
// заряда push-служба всё ещё будит устройство. Без заголовка сообщение считается
// "normal" и на телефоне с низким зарядом придерживается до следующего пробуждения,
// а уведомление о заявке нужно человеку тогда же, когда оно случилось - в этом весь
// смысл доставки наружу. На вид уведомления (всплывающий баннер) заголовок не влияет
// никак: всплытие решает система по важности своего канала уведомлений, сайту она
// не подчиняется - проверено на Samsung в двух браузерах, см. #974.
const pushMessageUrgency = webpush.UrgencyHigh

// pushMaxConcurrentDeliveries limits active user deliveries per service. A user's
// subscriptions are processed sequentially within one shared timeout.
const pushMaxConcurrentDeliveries = 30

// PushShutdownGrace -- сколько main.go ждёт завершения уже запущенных отправок при
// остановке сервера, ПОСЛЕ e.Shutdown (см. Shutdown). Короче общего 10-секундного
// окна остановки HTTP-сервера: push - канал поверх основной функциональности, не
// более важный, чем не тянуть время процесса.
const PushShutdownGrace = 5 * time.Second

// PushPayload -- полезная нагрузка push-уведомления: компактная копия того, что уже
// легло в notifications, под предел размера push-сервисов. ApplicationID опционален --
// фронт открывает заявку по нему, если событие с ней связано.
type PushPayload struct {
	storedEvent    bool   // Only internal dispatch of a committed row sets this flag.
	backgroundBody string // Allowlisted organization and number only, never raw event text.
	Title          string `json:"title"`
	Message        string `json:"message"`
	Type           string `json:"type"`
	NotificationID int    `json:"notification_id"`
	ApplicationID  *int   `json:"application_id,omitempty"`
	URL            string `json:"url,omitempty"`
}

// PushSender -- то, что нужно от push-рассылки notificationService (#974). Узкий
// интерфейс, а не прямая зависимость от pushService: точка интеграции легко подменяется
// в тестах и остаётся nil-safe, если push вообще не подключён (offline, тесты).
type PushSender interface {
	Send(ctx context.Context, userID int, payload PushPayload)
}

// PushService -- подписки браузеров и доставка Web Push поверх уже созданного
// уведомления.
type PushService interface {
	// Subscribe -- upsert по endpoint: повторная подписка того же браузера не плодит
	// строк, а общий компьютер со сменившимся входом переезжает на нового владельца.
	Subscribe(ctx context.Context, userID int, rawKey string, req models.PushSubscribeRequest, userAgent string) error
	// Unsubscribe снимает подписку, только если она принадлежит userID.
	Unsubscribe(ctx context.Context, userID int, rawKey, endpoint string) error
	// ListDevices -- подписки пользователя для экрана настроек, без ключей и endpoint.
	ListDevices(ctx context.Context, userID int) ([]models.PushDevice, error)
	// Send рассылает payload всем подпискам пользователя. Не возвращает ошибку -- это
	// доставка "сверху" над уже свершившимся событием (notification_service.go), сбой
	// одной или всех подписок не должен всплывать в вызывающий код.
	Send(ctx context.Context, userID int, payload PushPayload)
	// Configured сообщает, заданы ли на сервере VAPID-ключи -- статус для экрана настроек.
	Configured() bool
	// PublicKey -- VAPID public key для PushManager.subscribe на фронте. Пустая строка,
	// если push не настроен.
	PublicKey() string
	// GetSummary -- сводка использования Web Push для админского раздела статистики
	// (#974, реализация в push_summary.go): не личная настройка, гейтится page.statistics.
	GetSummary(ctx context.Context) (*models.PushSummary, error)
	// Shutdown ждёт завершения уже запущенных фоновых отправок, но не дольше срока,
	// отведённого ctx. main.go зовёт её ПОСЛЕ e.Shutdown, перед тем как процесс
	// завершится: без этого рантайм Go убивает недоделанные отправки молча вместе со
	// всем процессом. Взводит признак остановки - новые Send() после вызова no-op'ятся.
	Shutdown(ctx context.Context)
}

type pushService struct {
	db            *gorm.DB
	publicKey     string
	privateKey    string
	subscriber    string
	httpClient    webpush.HTTPClient
	proxySelector pushProxySelector
	// sync -- true заставляет Send отправлять и ждать завершения в вызывающей
	// горутине. Нужен тестам, которые проверяют результат рассылки (создание/удаление
	// подписки, счётчик неудач) сразу после вызова, без гонки с фоновой горутиной. В
	// проде остаётся false -- см. WithPushSyncSend.
	sync bool

	delivery pushDeliveryQueue
	// endpointGuard -- проверка адреса службы доставки (#2466): адрес приходит от
	// браузера и без проверки уводил бы исходящий запрос сервера куда угодно, в том
	// числе внутрь сети заказчика. Читать через guard(), не напрямую.
	endpointGuard *pushEndpointGuard
}

// PushServiceOption конфигурирует pushService при создании.
type PushServiceOption func(*pushService)

// WithPushSyncSend переключает Send на синхронную отправку в вызывающей горутине.
func WithPushSyncSend() PushServiceOption {
	return func(s *pushService) { s.sync = true }
}

// WithPushHTTPClient подменяет HTTP-клиент отправки -- точка внедрения httptest-сервера
// в тестах вместо реального push-сервиса браузера.
func WithPushHTTPClient(c webpush.HTTPClient) PushServiceOption {
	return func(s *pushService) { s.httpClient = c }
}

// strictPushEndpointGuard -- страж по умолчанию: без белого списка и без поблажек
// локальным адресам. Общий на процесс, состояние его методы не меняют.
var strictPushEndpointGuard = newPushEndpointGuard(nil)

// guard -- страж адреса, никогда не nil. pushService в паре тестов собирается литералом
// структуры, минуя NewPushService, и запасной вариант тут закрытый, а не пропускающий:
// забытый страж должен означать строгую проверку, а не отправку без проверки вовсе.
func (s *pushService) guard() *pushEndpointGuard {
	if s.endpointGuard == nil {
		return strictPushEndpointGuard
	}
	return s.endpointGuard
}

// WithPushAllowedHosts сужает круг служб доставки до перечисленных узлов (#2466,
// параметр PUSH_ALLOWED_HOSTS). Пустой список сохраняет любые публичные службы при
// прямой отправке; через исходящий прокси допускаются известные службы браузеров.
// Заполненный список применяется на обоих маршрутах, в том числе для своих служб.
func WithPushAllowedHosts(hosts []string) PushServiceOption {
	return func(s *pushService) { s.endpointGuard.allowedHosts = normalizePushAllowedHosts(hosts) }
}

// WithPushLocalEndpoints разрешает подписки на петлю и частные сети, в том числе по
// http. ТОЛЬКО для тестов: подставной push-сервис поднимается httptest-ом на
// http://127.0.0.1. В cmd/server/main.go этой опции быть не должно - она снимает ровно
// ту защиту, ради которой заведён pushEndpointGuard.
func WithPushLocalEndpoints() PushServiceOption {
	return func(s *pushService) { s.endpointGuard.allowLocal = true }
}

// NewPushService создаёт сервис Web Push. Пустые publicKey/privateKey -- штатный режим
// "push выключен": Subscribe/Unsubscribe/ListDevices работают как обычно (подписка на
// экране настроек сохраняется), а Send молча ничего не отправляет.
func NewPushService(db *gorm.DB, publicKey, privateKey, subscriber string, opts ...PushServiceOption) PushService {
	s := &pushService{
		db: db, publicKey: publicKey, privateKey: privateKey, subscriber: normalizePushSubscriber(subscriber),
		endpointGuard: newPushEndpointGuard(nil),
	}
	for _, opt := range opts {
		opt(s)
	}
	if s.httpClient == nil {
		s.httpClient = s.newGuardedHTTPClient()
	}
	return s
}

// normalizePushSubscriber снимает схему mailto: с адреса контакта перед передачей в
// webpush-go. Библиотека приписывает mailto: сама всему, что не начинается с https:
// (vapid.go), поэтому готовое значение из VAPID_SUBJECT превращалось в подписи в
// "mailto:mailto:адрес". Google и Mozilla на это поле смотрят сквозь пальцы, а Apple
// отвергает запрос с 403 - на живом iPhone (#974) не доходило НИ ОДНО уведомление, при
// том что Android и компьютер работали. В параметре схему оставляем: человеку, который
// читает .env, она говорит, что здесь адрес почты, а не что-то другое.
func normalizePushSubscriber(subscriber string) string {
	return strings.TrimPrefix(strings.TrimSpace(subscriber), "mailto:")
}

func (s *pushService) Configured() bool {
	return s.publicKey != "" && s.privateKey != ""
}

func (s *pushService) PublicKey() string {
	return s.publicKey
}

func (s *pushService) withCurrentDevice(ctx context.Context, userID int, key string, fn func(*gorm.DB, *models.BrowserDevice, *models.UserDevice, string) error) error {
	id, ok := SessionIdentityFromContext(ctx)
	if !ok || !validSessionBinding(id) || id.ImpersonatedBy != nil || id.OwnerUserID != userID {
		return invalidSession()
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		owner, err := lockSessionUser(ctx, tx, userID)
		if err != nil {
			return err
		}
		if !owner.IsActive || owner.IsBanned {
			return invalidSession()
		}
		browser, err := CurrentBrowser(ctx, tx, userID, id.FamilyID, key, true)
		if err != nil {
			return err
		}
		pref, err := lockedPreference(tx, userID, browser.ID)
		if err != nil {
			return err
		}
		if pref.RevokedAt != nil {
			return browserMismatch()
		}
		return fn(tx, browser, pref, id.FamilyID)
	})
	if err != nil {
		return sessionTransactionError(err)
	}
	return nil
}

func (s *pushService) Subscribe(ctx context.Context, userID int, rawKey string, req models.PushSubscribeRequest, userAgent string) error {
	if req.Endpoint == "" || len(req.Endpoint) > 512 || req.Keys.P256dh == "" || len(req.Keys.P256dh) > 255 || req.Keys.Auth == "" || len(req.Keys.Auth) > 255 {
		return apperr.Validation("Некорректная подписка браузера")
	}
	if err := s.checkEndpointOnSubscribe(ctx, userID, req.Endpoint); err != nil {
		return apperr.Validation(err.Error())
	}
	return s.withCurrentDevice(ctx, userID, rawKey, func(tx *gorm.DB, b *models.BrowserDevice, p *models.UserDevice, family string) error {
		var old models.PushSubscription
		found := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("endpoint = ?", req.Endpoint).Limit(1).Find(&old)
		if found.Error != nil {
			return found.Error
		}
		sameKeys := found.RowsAffected == 1 && old.P256dh == req.Keys.P256dh && old.Auth == req.Keys.Auth
		// A paused profile from a full restore is not a legacy subscription:
		// in particular it must never override a stored manual opt-out.
		legacy := sameKeys && old.DeviceID == nil && old.BindingVersion == "" && old.UserID == userID
		if req.Auto && old.BindingVersion == "restore" && !sameKeys {
			return apperr.Conflict("Подтвердите подписку заново в настройках браузера.")
		}
		if req.Auto && !p.PushEnabled && !legacy {
			return apperr.Conflict("Подтвердите включение уведомлений на этом устройстве.")
		}
		sameDevice := old.DeviceID != nil && *old.DeviceID == b.ID
		if found.RowsAffected == 1 && !sameDevice && !sameKeys {
			return apperr.Conflict("Подтвердите подписку заново в настройках браузера.")
		}
		if sameDevice && sameKeys && old.UserID == userID && old.FamilyID == family && old.BindingVersion == b.BindingVersion && !old.Paused && p.PushEnabled {
			return nil
		}
		// Serialize re-subscriptions with owner changes. A delayed response from
		// the previous subscription must not update this delivery record.
		if err := tx.Where("device_id = ? OR id = ?", b.ID, old.ID).Delete(&models.PushSubscription{}).Error; err != nil {
			return err
		}
		version := uuid.NewString()
		if err := tx.Model(b).Update("binding_version", version).Error; err != nil {
			return err
		}
		if err := tx.Model(p).Update("push_enabled", true).Error; err != nil {
			return err
		}
		sub := models.PushSubscription{UserID: userID, DeviceID: &b.ID, FamilyID: family, BindingVersion: version,
			Endpoint: req.Endpoint, P256dh: req.Keys.P256dh, Auth: req.Keys.Auth, UserAgent: nullableString(userAgent)}
		return tx.Create(&sub).Error
	})
}

// checkEndpointOnSubscribe проверяет адрес в момент сохранения подписки (#2466).
// Проверять только перед отправкой было бы мало: негодные адреса копились бы в базе и
// срабатывали при каждой следующей рассылке, а человек узнавал бы об отказе не тогда,
// когда нажал "включить уведомления".
//
// Возвращаемая ошибка идёт пользователю в интерфейс как есть (PushHandler.Subscribe
// отдаёт её текст в 400, фронт показывает его в уведомлении), поэтому технического
// префикса "push subscribe:", как у соседних ошибок этого метода, здесь нет.
func (s *pushService) checkEndpointOnSubscribe(ctx context.Context, userID int, endpoint string) error {
	err := s.checkEndpoint(ctx, endpoint)
	if err == nil {
		return nil
	}
	if errors.Is(err, errPushEndpointUnresolved) {
		// Имя не разрешилось - это не приговор: установка внутри сети заказчика
		// может ходить наружу через прокси и не иметь наружного DNS вовсе. Политика
		// маршрута уже проверена; direct проверит выбранный IP при соединении,
		// а proxy допускает только разрешённые службы.
		slog.Warn("push: адрес подписки не удалось проверить - имя не разрешается",
			"user_id", userID, "endpoint_host", pushEndpointHost(endpoint), "error", err)
		return nil
	}
	slog.Warn("push: подписка отклонена - недопустимый адрес службы уведомлений",
		"user_id", userID, "endpoint_host", pushEndpointHost(endpoint), "error", err)
	return err
}

func (s *pushService) Unsubscribe(ctx context.Context, userID int, rawKey, endpoint string) error {
	return s.withCurrentDevice(ctx, userID, rawKey, func(tx *gorm.DB, b *models.BrowserDevice, p *models.UserDevice, family string) error {
		result := tx.Where("user_id = ? AND device_id = ? AND family_id = ? AND binding_version = ? AND endpoint = ?", userID, b.ID, family, b.BindingVersion, endpoint).Delete(&models.PushSubscription{})
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		return tx.Model(p).Update("push_enabled", false).Error
	})
}

func (s *pushService) ListDevices(ctx context.Context, userID int) ([]models.PushDevice, error) {
	var rows []models.PushSubscription
	if err := s.db.WithContext(ctx).
		Where("user_id = ?", userID).
		Order("created_at DESC").
		Find(&rows).Error; err != nil {
		return nil, fmt.Errorf("list push subscriptions: %w", err)
	}
	out := make([]models.PushDevice, 0, len(rows))
	for _, r := range rows {
		ua := ""
		if r.UserAgent != nil {
			ua = *r.UserAgent
		}
		out = append(out, models.PushDevice{
			ID: r.ID, UserAgent: ua, CreatedAt: r.CreatedAt, LastSuccessAt: r.LastSuccessAt,
		})
	}
	return out, nil
}

// Send -- см. PushService.Send. Пустые VAPID-ключи -- штатный no-op (push выключен на
// сервере), рассылка не запускается вовсе.
func (s *pushService) Send(ctx context.Context, userID int, payload PushPayload) {
	if !s.Configured() {
		return
	}
	// Keep the existing admission checks before normalization. A generic preview
	// must not turn an invalid caller payload into accepted queue work. Caller
	// URLs are never a delivery input; only the fixed destination below is used.
	payload.URL = ""
	_, valid := preparePushMessage(payload)
	if !valid {
		s.delivery.counters.invalid.Add(1)
		s.delivery.reportLoss()
		return
	}
	// Push can remain queued outside a session and after a consent change. Never
	// admit a personal preview (including direct PushSender callers) to the queue.
	body, valid := preparePushMessage(genericPushPayload(payload.NotificationID))
	if !valid {
		s.delivery.counters.invalid.Add(1)
		s.delivery.reportLoss()
		return
	}
	if payload.storedEvent {
		// The queue retains only the row ID. Resolve its current audience on delivery.
		body = []byte(strconv.Itoa(payload.NotificationID))
	}
	if s.sync {
		s.delivery.mu.Lock()
		stopping := s.delivery.stopping
		s.delivery.mu.Unlock()
		if !stopping {
			s.sendBody(ctx, userID, body)
		}
		return
	}
	// Request cancellation does not retract a notification already stored in-app.
	// enqueue is bounded and nonblocking; no goroutine is created for this job.
	s.delivery.enqueue(userID, body, s.sendBody)
}

// Shutdown -- см. PushService.Shutdown.
func (s *pushService) Shutdown(ctx context.Context) {
	s.delivery.shutdown(ctx)
}

const pushSubscriptionPageSize = 100

func (s *pushService) sendBody(ctx context.Context, userID int, message []byte) {
	if ctx.Err() != nil {
		return
	}
	var upperID int
	if err := s.db.WithContext(ctx).Model(&models.PushSubscription{}).
		Where("user_id = ?", userID).Select("COALESCE(MAX(id), 0)").Scan(&upperID).Error; err != nil {
		if ctx.Err() == nil {
			slog.Error("push: не удалось определить границу подписок", "user_id", userID, "error", err)
		}
		return
	}
	if upperID == 0 {
		return
	}
	notificationID := 0
	if id, err := strconv.Atoi(string(message)); err == nil {
		if id <= 0 {
			return
		}
		notificationID = id
		_, deliver, err := s.storedNotificationPreview(ctx, userID, notificationID)
		if err != nil {
			slog.Error("push: не удалось подготовить уведомление", "notification_id", notificationID, "error", err)
			return
		}
		if !deliver {
			return
		}
	}
	lastID := 0
	for lastID < upperID && ctx.Err() == nil {
		var subs []pushRecipient
		if err := s.pushRecipients(ctx, time.Now().UTC()).
			Where("push_subscriptions.user_id = ? AND push_subscriptions.id > ? AND push_subscriptions.id <= ?", userID, lastID, upperID).
			Order("push_subscriptions.id").Limit(pushSubscriptionPageSize).Find(&subs).Error; err != nil {
			if ctx.Err() == nil {
				slog.Error("push: не удалось прочитать подписки пользователя", "user_id", userID, "error", err)
			}
			return
		}
		if len(subs) == 0 {
			return
		}
		lastID = subs[len(subs)-1].ID
		for _, sub := range subs {
			if ctx.Err() != nil {
				return
			}
			if !sub.Live && !sub.Trusted {
				continue
			}
			body, err := s.pushSignal(sub, notificationID, time.Now().UTC())
			if err != nil {
				slog.Error("push: не удалось подготовить сигнал", "subscription_id", sub.ID)
				continue
			}
			s.deliver(ctx, sub.PushSubscription, body)
		}
	}
}

func (s *pushService) deliver(ctx context.Context, sub models.PushSubscription, message []byte) {
	if ctx.Err() != nil {
		return
	}
	// Повторная проверка перед отправкой (#2466): в базе лежат подписки, сохранённые
	// до того, как проверка появилась, а разрешение имени могло измениться с момента
	// подписки. Неразрешимое имя допускается только с проверенной политикой маршрута:
	// direct проверит IP при соединении, proxy ограничен разрешёнными службами.
	if err := s.checkEndpoint(ctx, sub.Endpoint); err != nil && !errors.Is(err, errPushEndpointUnresolved) {
		if ctx.Err() != nil {
			return
		}
		slog.Warn("push: отправка отменена - недопустимый адрес службы уведомлений",
			"subscription_id", sub.ID, "user_id", sub.UserID, "endpoint_host", pushEndpointHost(sub.Endpoint), "error", err)
		// Через счётчик неудач, а не удалением на месте: причина остаётся видна
		// администратору в разборе доставки (last_error), а сама строка всё равно
		// уйдёт после pushSubscriptionFailureLimit попыток - годным такой адрес уже
		// не станет.
		s.recordFailure(ctx, sub, "адрес отклонён проверкой: "+err.Error())
		return
	}
	if ctx.Err() != nil {
		return
	}
	resp, err := webpush.SendNotificationWithContext(ctx, message, &webpush.Subscription{
		Endpoint: sub.Endpoint,
		Keys:     webpush.Keys{P256dh: sub.P256dh, Auth: sub.Auth},
	}, &webpush.Options{
		HTTPClient:      s.httpClient,
		Subscriber:      s.subscriber,
		TTL:             pushMessageTTLSeconds,
		Urgency:         pushMessageUrgency,
		VAPIDPublicKey:  s.publicKey,
		VAPIDPrivateKey: s.privateKey,
	})
	if ctx.Err() != nil {
		if resp != nil && resp.Body != nil {
			resp.Body.Close()
		}
		return
	}
	if err != nil {
		if errors.Is(err, webpush.ErrMaxPadExceeded) {
			// Payload не влез в бюджет push-сервиса ДО сетевого запроса (webpush-go
			// считает размер локально, см. buildPushMessage). Это наш баг кодирования,
			// а не проблема подписки - счётчик неудач нарочно не трогаем: он копится,
			// когда подписка "виновата" (сеть, таймаут, 5xx), и после
			// pushSubscriptionFailureLimit подряд таких случаев подписку удаляет
			// recordFailure. Наказывать ни в чём не повинное устройство за нашу
			// ошибку было бы неправильно - логируем громко и переходим к следующей
			// подписке.
			slog.Error("push: payload превысил предел размера push-сервиса - подписка тут ни при чём",
				"subscription_id", sub.ID, "user_id", sub.UserID, "error", err)
			return
		}
		s.recordFailure(ctx, sub, safePushDeliveryError(err))
		return
	}
	defer resp.Body.Close()

	switch {
	case shouldDropSubscription(resp.StatusCode):
		// 404/410 (RFC 8030): push-сервис подтверждает, что endpoint больше не
		// существует -- браузер снял подписку сам. Удаляем сразу, без накопления
		// счётчика неудач: ждать десять таких ответов подряд незачем.
		if err := s.deliveryTarget(ctx, sub).Delete(&models.PushSubscription{}).Error; err != nil {
			slog.Error("push: не удалось удалить мёртвую подписку", "subscription_id", sub.ID, "error", err)
		}
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		s.recordSuccess(ctx, sub)
	default:
		s.recordFailure(ctx, sub, fmt.Sprintf("push service responded %d", resp.StatusCode))
	}
}

// shouldDropSubscription решает по HTTP-статусу push-сервиса, мертва ли подписка
// однозначно (без накопления счётчика неудач). 404/410 по RFC 8030 значат, что
// push-сервис сам подтверждает: endpoint больше не существует.
func shouldDropSubscription(statusCode int) bool {
	return statusCode == http.StatusNotFound || statusCode == http.StatusGone
}

// A response can arrive after this browser has changed owners or resubscribed.
func (s *pushService) deliveryTarget(ctx context.Context, sub models.PushSubscription) *gorm.DB {
	return s.db.WithContext(ctx).Model(&models.PushSubscription{}).
		Where("id = ? AND user_id = ? AND device_id = ? AND binding_version = ? AND family_id = ? AND NOT paused",
			sub.ID, sub.UserID, sub.DeviceID, sub.BindingVersion, sub.FamilyID)
}

func (s *pushService) recordSuccess(ctx context.Context, sub models.PushSubscription) {
	now := time.Now()
	if err := s.deliveryTarget(ctx, sub).
		Updates(map[string]any{"last_success_at": now, "failed_count": 0, "last_error": nil}).Error; err != nil {
		slog.Error("push: не удалось отметить успешную доставку", "subscription_id", sub.ID, "error", err)
	}
}

// recordFailure копит счётчик неудач и удаляет подписку, если она перевалила
// pushSubscriptionFailureLimit -- иначе мёртвые строки (сеть/таймаут/5xx без явного
// 404/410) копились бы вечно.
func (s *pushService) recordFailure(ctx context.Context, sub models.PushSubscription, errMsg string) {
	if ctx.Err() != nil {
		return
	}
	newCount := sub.FailedCount + 1
	if newCount >= pushSubscriptionFailureLimit {
		result := s.deliveryTarget(ctx, sub).Delete(&models.PushSubscription{})
		if err := result.Error; err != nil {
			slog.Error("push: не удалось удалить подписку после серии неудач", "subscription_id", sub.ID, "error", err)
			return
		}
		if result.RowsAffected == 0 {
			return
		}
		slog.Warn("push: подписка удалена после серии неудачных доставок",
			"subscription_id", sub.ID, "failed_count", newCount, "last_error", errMsg)
		return
	}
	if err := s.deliveryTarget(ctx, sub).
		Updates(map[string]any{"failed_count": newCount, "last_error": errMsg}).Error; err != nil {
		slog.Error("push: не удалось записать неудачную доставку", "subscription_id", sub.ID, "error", err)
	}
}

// nullableString -- пустая строка становится nil: пустой User-Agent незачем хранить как
// пустую строку в nullable-колонке.
func nullableString(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
