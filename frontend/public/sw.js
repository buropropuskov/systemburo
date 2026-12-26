// Service worker Web Push (#974): показывает системное уведомление, когда
// вкладка приложения закрыта, и по клику ведёт человека к заявке, из-за
// которой пришло уведомление. Лежит в public/ - Vite копирует его в корень
// сборки как есть, регистрация с default scope покрывает весь сайт.
//
// Регистрирует этот файл фронт при включении push в настройках уведомлений
// (frontend/src/utils/webPushSubscription.js) - не на каждом входе.

// Обновлённый обработчик не должен ждать, пока человек закроет все вкладки:
// без этой пары новая версия висит в waiting, а клики продолжает обрабатывать
// старая. claim() к тому же забирает под управление уже открытые страницы -
// от этого зависит navigate() ниже. Обработчика fetch нет,
// поэтому захват открытых страниц им ничем не грозит.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Картинка уведомления говорит о поводе раньше, чем человек прочтёт текст: в шторке
// сначала видно значок. Плашка у всех одна - индиговая, как знак в шапке системы, - а
// символ внутри разный, и все символы взяты из того же набора, которым нарисовано меню
// (navIcons.js): конверт у Центра заявок, щит с галочкой у прав, газета у новостей.
// Незнакомый тип получает общий знак системы, а не пустоту.
const TYPE_ICONS = {
  application_created: 'application',
  application_pending_acceptance: 'application',
  application_forwarded: 'application',
  application_approval_required: 'approval',
  application_elements_changed: 'application',
  application_dates_changed: 'application',
  application_expiring: 'application',
  application_withdrawn: 'application',
  application_approval_reminder: 'approval',
  application_status_changed: 'approval',
  application_supplement_ready: 'approval',
  application_supplement_decided: 'approval',
  application_question: 'question',
  application_answer: 'question',
  password_changed: 'security',
  user_banned: 'security',
  user_unbanned: 'security',
  login_blocked: 'security',
  password_rotated: 'security',
  password_expiring: 'security',
  password_rotation_report: 'security',
  directory_entry_pending: 'content',
  directory_entry_resolved: 'content',
  maintenance_scheduled: 'content',
  trash_restored: 'content',
  archive_quota_warning: 'content',
  error_spike: 'content',
  news_published: 'content',
  document_published: 'content',
  feedback_created: 'content',
  feedback_answered: 'content',
};

function iconForType(type) {
  const name = TYPE_ICONS[type];
  return name ? `/notification-icon-${name}.png` : '/notification-icon.png';
}

// Значок строки состояния тоже свой на каждый повод: до этого он был один, и в шторке
// все уведомления выглядели одинаково, пока их не развернёшь. Знака Бюро в нём нет и
// быть не может - значок монохромный и размером с букву, двум символам там не разойтись,
// поэтому принадлежность к системе несёт крупная картинка, а значок - повод.
function badgeForType(type) {
  const name = TYPE_ICONS[type];
  return name ? `/notification-badge-${name}.png` : '/notification-badge.png';
}

// Кэш содержит только случайную метку. Без неё (выход без сети, смена
// владельца, недоступное хранилище) ничего не запрашиваем и не показываем.
async function deliveryMarker() {
  const cache = await self.caches.open('buro-push-v1');
  return (await cache.match('/push-delivery'))?.text();
}

async function preview(signal) {
  if (typeof signal !== 'string' || !signal) return null;
  try {
    const marker = await deliveryMarker();
    if (!marker) return null;
    const response = await self.fetch('/api/push/preview', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ signal }),
    });
    if (!response.ok) return null;
    const result = await response.json();
    if (result?.success !== true || !result.data?.title || marker !== await deliveryMarker()) return null;
    return result.data;
  } catch {
    return null;
  }
}

self.addEventListener('push', event => {
  let signal;
  try { signal = event.data?.json()?.signal; } catch { return; }
  event.waitUntil((async () => {
    const data = await preview(signal);
    if (!data) return;
    await self.registration.showNotification(data.title, {
      body: data.body || '',
      icon: iconForType(data.type),
      badge: badgeForType(data.type),
      tag: data.tag || undefined,
      renotify: Boolean(data.tag),
      data: { signal },
    });
  })());
});

// Сколько ждём ответа вкладки, прежде чем считать её глухой. Вкладка отвечает
// синхронно в обработчике сообщения, так что задержка тут - не про скорость
// роутера, а про «слушателя нет вовсе»: бандл, загруженный до выката, о
// сообщении не знает и не ответит никогда.
const APP_NAVIGATE_TIMEOUT_MS = 700;

/**
 * Просит открытую вкладку сменить маршрут своими силами. Основной путь: переход
 * внутри приложения без перезагрузки, и работает он даже когда вкладка этому
 * worker'у не подчиняется. Ответ - признак того, что слушатель на той стороне
 * есть; молчание означает «переходи сам».
 */
function askAppToNavigate(client, url) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), APP_NAVIGATE_TIMEOUT_MS);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data?.ok === true);
    };
    client.postMessage({ type: 'push-navigate', url }, [channel.port2]);
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const signal = event.notification.data?.signal;

  event.waitUntil(
    (async () => {
      const data = await preview(signal);
      if (!data) return;
      const targetUrl = /^\/(?:news|\?open_application=[1-9]\d*)?$/.test(data.url) ? data.url : '/';
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = windows.find((client) => 'focus' in client);
      if (!existing) {
        await self.clients.openWindow(targetUrl);
        return;
      }

      await existing.focus();
      if (await askAppToNavigate(existing, targetUrl)) return;

      // Вкладка не ответила. navigate() перезагружает страницу целиком и
      // разрешён только для клиента под управлением этого worker'а: на стенде
      // вкладка, открытая до включения push, получала здесь отказ - окно
      // всплывало сфокусированным, но оставалось на прежней странице, и
      // человек не понимал, куда делась заявка. Отказ не тупик: открываем
      // адрес новым окном.
      try {
        if ('navigate' in existing) {
          await existing.navigate(targetUrl);
          return;
        }
      } catch (err) {
        console.warn('[sw] переход в открытой вкладке отклонён, открываю новым окном:', err);
      }
      await self.clients.openWindow(targetUrl);
    })(),
  );
});
