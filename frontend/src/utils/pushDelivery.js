// В Cache Storage хранится только случайная метка разрешения. Без неё sw.js
// не показывает уведомления, даже если сеть вернулась после выхода без связи.
const CACHE = 'buro-push-v1'
const KEY = '/push-delivery'
export async function setPushDelivery(enabled, current) {
  if (!navigator.serviceWorker || !window.caches) return !navigator.serviceWorker
  try {
    const cache = await window.caches.open(CACHE)
    if (!current()) return false
    if (enabled) {
      const marker = crypto.getRandomValues(new Uint32Array(4)).join('-')
      await cache.put(KEY, new Response(marker))
      // Отключение могло завершиться первым. Удаляем только свою запоздалую запись.
      if (!current() && await (await cache.match(KEY))?.text() === marker) await cache.delete(KEY)
    } else await cache.delete(KEY)
    return current()
  } catch { return false }
}

// Читаем тот же признак, который проверяет обработчик push перед показом.
// Отсутствие метки и ошибка чтения требуют разных подсказок в настройках.
export async function readPushDelivery() {
  try {
    const cache = await window.caches.open(CACHE)
    return Boolean(await (await cache.match(KEY))?.text())
  } catch { return null }
}
