import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Service worker живёт в public/ и в приложение не импортируется, поэтому до
 * сих пор не был покрыт ничем. Проверка на живом стенде (#974) показала, что
 * уведомления о заявке приходили молча, мимо человека: браузер заменяет
 * уведомление с прежним тегом без всплытия и звука, если не потребовать
 * повторного оповещения. Здесь файл читается с диска и выполняется в песочнице
 * с подставным self - так проверяется ровно то, что уедет на стенд.
 */
function loadServiceWorker({ windows = [] } = {}) {
  const source = readFileSync(resolve(__dirname, '../../public/sw.js'), 'utf8');
  const listeners = {};
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const openWindow = vi.fn().mockResolvedValue(undefined);
  const claim = vi.fn().mockResolvedValue(undefined);
  const skipWaiting = vi.fn();
  const marker = vi.fn().mockResolvedValue('allowed');
  const fetch = vi.fn().mockResolvedValue(response({ title: 'Событие', url: '/?open_application=121' }));
  const self = {
    caches: { open: async () => ({ match: async () => ({ text: marker }) }) },
    fetch,
    addEventListener: (name, handler) => { listeners[name] = handler; },
    skipWaiting,
    registration: { showNotification },
    clients: {
      matchAll: vi.fn().mockResolvedValue(windows),
      openWindow,
      claim,
    },
  };
  new Function('self', source)(self);
  return { fetch, marker, listeners, showNotification, openWindow, claim, skipWaiting };
}

/**
 * Вкладка приложения. `answers: false` - бандл, загруженный до выката: слушателя
 * сообщения у него нет, и на просьбу перейти он молчит.
 */
function windowClient({ answers = true, navigateFails = false } = {}) {
  return {
    focus: vi.fn().mockResolvedValue(undefined),
    navigate: navigateFails
      ? vi.fn().mockRejectedValue(new TypeError('client not controlled'))
      : vi.fn().mockResolvedValue(undefined),
    postMessage: vi.fn((message, transfer) => {
      if (!answers) return;
      transfer?.[0]?.postMessage({ ok: true });
    }),
  };
}

function clickEvent(signal) {
  const waits = [];
  const event = {
    notification: { close: vi.fn(), data: { signal } },
    waitUntil: (p) => { waits.push(p); return p; },
  };
  return { event, done: () => Promise.all(waits) };
}

function response(data) {
  return { ok: true, json: async () => ({ success: true, data }) };
}

async function push(sw, signal, data) {
  if (data) sw.fetch.mockResolvedValueOnce(response({ title: 'Событие', ...data }));
  let done;
  sw.listeners.push({ data: { json: () => ({ signal }) }, waitUntil: p => { done = p; } });
  await done;
}

describe('service worker: показ push-уведомления', () => {
  let sw;

  beforeEach(() => {
    sw = loadServiceWorker();
  });

  it('показывает только проверенное описание, сохраняет для клика только сигнал', async () => {
    await push(sw, 'opaque', { title: 'Согласование', body: 'Требуется решение', url: '/?open_application=124', tag: 'a' });
    expect(sw.fetch).toHaveBeenCalledWith('/api/push/preview', expect.objectContaining({
      method: 'POST', credentials: 'same-origin', cache: 'no-store', body: JSON.stringify({ signal: 'opaque' }),
    }));
    expect(sw.showNotification).toHaveBeenCalledWith('Согласование', expect.objectContaining({
      body: 'Требуется решение', tag: 'a', renotify: true, data: { signal: 'opaque' },
      icon: '/notification-icon.png', badge: '/notification-badge.png',
    }));
  });

  it('разные события по заявке не затирают друг друга, повтор получает прежний тег', async () => {
    for (const tag of ['a', 'b', 'b']) await push(sw, 'signal', { tag, type: 'application_dates_changed' });
    expect(sw.showNotification.mock.calls.map(([, options]) => options.tag)).toEqual(['a', 'b', 'b']);
  });

  it('без тега не группирует и не требует повторного оповещения', async () => {
    await push(sw, 'signal');
    const [, options] = sw.showNotification.mock.calls[0];
    expect(options.tag).toBeUndefined();
    expect(options.renotify).toBe(false);
  });

  // Значок говорит о поводе раньше, чем человек прочтёт текст: в шторке сначала видно
  // картинку. Плашка у всех одна, символ внутри разный.
  it.each([
    ['application_pending_acceptance', '/notification-icon-application.png'],
    ['application_approval_required', '/notification-icon-approval.png'],
    ['application_question', '/notification-icon-question.png'],
    ['password_changed', '/notification-icon-security.png'],
    ['news_published', '/notification-icon-content.png'],
  ])('тип %s получает свою картинку и свой значок', async (type, expected) => {
    await push(sw, 'signal', { type });

    const [, options] = sw.showNotification.mock.calls[0];
    expect(options.icon).toBe(expected);
    // Значок строки состояния тоже свой: иначе в шторке все уведомления
    // выглядят одинаково, пока их не развернёшь.
    expect(options.badge).toBe(expected.replace('notification-icon-', 'notification-badge-'));
  });

  it('незнакомый тип получает общий знак системы, а не пустоту', async () => {
    await push(sw, 'signal', { type: 'нечто_неизвестное' });

    const [, options] = sw.showNotification.mock.calls[0];
    expect(options.icon).toBe('/notification-icon.png');
    expect(options.badge).toBe('/notification-badge.png');
  });

  it('worker забирает управление сразу, не дожидаясь закрытия вкладок', async () => {
    sw.listeners.install({});
    await sw.listeners.activate({ waitUntil: (p) => p });

    expect(sw.skipWaiting).toHaveBeenCalled();
    expect(sw.claim).toHaveBeenCalled();
  });

  it('отбрасывает старые и повреждённые сообщения, даже если есть текст', async () => {
    sw.listeners.push({ data: { json: () => { throw new Error(); }, text: () => 'текст' } });
    sw.listeners.push({ data: { json: () => ({ title: 'Старое событие' }) }, waitUntil: p => p });
    expect(sw.fetch).not.toHaveBeenCalled();
    expect(sw.showNotification).not.toHaveBeenCalled();
  });

  it('при выходе без связи не обращается к серверу и не показывает карточку', async () => {
    sw.marker.mockResolvedValue(null);
    await push(sw, 'signal');
    expect(sw.fetch).not.toHaveBeenCalled();
    expect(sw.showNotification).not.toHaveBeenCalled();
  });

  it('отбрасывает ответ при смене пользователя, сетевой ошибке и отказе сервера', async () => {
    sw.marker.mockResolvedValueOnce('old');
    await push(sw, 'signal');
    sw.fetch.mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ ok: false });
    await push(sw, 'signal');
    await push(sw, 'signal');
    expect(sw.showNotification).not.toHaveBeenCalled();
  });

  it('при клике повторно проверяет сигнал и не переходит при отзыве', async () => {
    await push(sw, 'signal');
    sw.fetch.mockResolvedValueOnce({ ok: false });
    const { event, done } = clickEvent(sw.showNotification.mock.calls[0][1].data.signal);
    sw.listeners.notificationclick(event);
    await done();
    expect(sw.fetch).toHaveBeenCalledTimes(2);
    expect(event.notification.close).toHaveBeenCalled();
    expect(sw.openWindow).not.toHaveBeenCalled();
  });
});

/**
 * Проверка на стенде: уведомление о заявке всплывало, по нажатию окно
 * приходило в фокус - и оставалось на прежней странице. Причина в том, что
 * navigate() запрещён для вкладки, которая этому worker'у не подчиняется
 * (открыта до включения push), а другого пути к заявке у обработчика не было.
 */
describe('service worker: переход по нажатию на уведомление', () => {
  it('открытую вкладку просит перейти саму, без перезагрузки', async () => {
    const client = windowClient();
    const sw = loadServiceWorker({ windows: [client] });
    const { event, done } = clickEvent('signal');

    sw.listeners.notificationclick(event);
    await done();

    expect(client.focus).toHaveBeenCalled();
    expect(client.postMessage).toHaveBeenCalledWith(
      { type: 'push-navigate', url: '/?open_application=121' },
      expect.any(Array),
    );
    expect(client.navigate).not.toHaveBeenCalled();
    expect(sw.openWindow).not.toHaveBeenCalled();
  });

  it('вкладка со старым бандлом молчит - переход идёт перезагрузкой', async () => {
    const client = windowClient({ answers: false });
    const sw = loadServiceWorker({ windows: [client] });
    const { event, done } = clickEvent('signal');

    sw.listeners.notificationclick(event);
    await done();

    expect(client.navigate).toHaveBeenCalledWith('/?open_application=121');
    expect(sw.openWindow).not.toHaveBeenCalled();
  });

  it('отказ navigate не оставляет человека на прежней странице - открывается новое окно', async () => {
    const client = windowClient({ answers: false, navigateFails: true });
    const sw = loadServiceWorker({ windows: [client] });
    const { event, done } = clickEvent('signal');

    sw.listeners.notificationclick(event);
    await done();

    expect(sw.openWindow).toHaveBeenCalledWith('/?open_application=121');
  });

  it('открытых вкладок нет - адрес открывается новым окном', async () => {
    const sw = loadServiceWorker({ windows: [] });
    const { event, done } = clickEvent('signal');

    sw.listeners.notificationclick(event);
    await done();

    expect(sw.openWindow).toHaveBeenCalledWith('/?open_application=121');
  });

  it('старая карточка с адресом без сигнала не открывает заявку', async () => {
    const sw = loadServiceWorker();
    const { event, done } = clickEvent(undefined);
    event.notification.data.url = '/?open_application=123';
    sw.listeners.notificationclick(event);
    await done();
    expect(sw.openWindow).not.toHaveBeenCalled();
  });

  it('после повторной проверки сохраняет переход к новостям', async () => {
    const sw = loadServiceWorker({ windows: [] });
    const { event, done } = clickEvent('signal');
    sw.fetch.mockResolvedValueOnce(response({ title: 'Новость', url: '/news' }));
    sw.listeners.notificationclick(event);
    await done();
    expect(sw.openWindow).toHaveBeenCalledWith('/news');
  });

  it('если адрес не предусмотрен, открывает корень сайта', async () => {
    const sw = loadServiceWorker({ windows: [] });
    const { event, done } = clickEvent('signal');
    sw.fetch.mockResolvedValueOnce(response({ title: 'Событие', url: '//other.example' }));

    sw.listeners.notificationclick(event);
    await done();

    expect(sw.openWindow).toHaveBeenCalledWith('/');
  });
});
