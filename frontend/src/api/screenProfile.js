import { getMe } from './auth'
import { sessionIdentity, sessionStamp } from '@/utils/sessionSync'

// Шапка, меню и обучение появляются не одновременно: часть ждёт права,
// другая — переход между страницами. Каждому даём первое чтение один раз.
// Последующий переход шапки и явная перепроверка запрашивают свежие данные.
const reads = new WeakMap()

export function forgetScreenProfile(auth) {
  reads.delete(auth)
}

// При выходе из «Войти как» режим снимается до ответа сервера. Старый токен
// ещё на месте, но обновлять по нему рабочие данные уже нельзя.
export function returningToAccount(auth) {
  return !auth.isImpersonating && auth.userPayload?.impersonated_by != null
}

export async function screenProfile(auth, reader, signal) {
  if (returningToAccount(auth)) return null
  const identity = sessionIdentity(auth)
  const stamp = sessionStamp()
  let entry = reads.get(auth)
  if (!entry || entry.identity !== identity || entry.stamp !== stamp || entry.controller?.signal.aborted ||
      (entry.done && (entry.readers.has(reader) || !entry.valid))) {
    const controller = signal && new AbortController()
    entry = { identity, stamp, controller, readers: new Set() }
    reads.set(auth, entry)
    // Уход с поста не должен прервать чтение, к которому уже присоединилась шапка.
    const cancel = () => { if (entry.readers.size === 1) controller.abort() }
    signal?.addEventListener('abort', cancel, { once: true })
    entry.promise = (async () => {
      const data = await getMe(controller ? { signal: controller.signal, keepDefaultTimeout: true } : undefined)
      if (reads.get(auth) !== entry || identity !== sessionIdentity(auth) || stamp !== sessionStamp()) return null
      if (!data || data.message || (data.id != null && auth.userId != null && data.id !== auth.userId)) {
        throw new Error('Не удалось получить профиль текущего пользователя')
      }
      // Не удерживаем в памяти ответ с контактами и прочими полями кабинета.
      const { id, username, first_name, last_name, middle_name, user_type_code, is_banned } = data
      entry.done = true
      entry.valid = !!id && !!user_type_code
      return { id, username, first_name, last_name, middle_name, user_type_code, is_banned }
    })().finally(() => signal?.removeEventListener('abort', cancel))
  }
  entry.readers.add(reader)
  try {
    const data = await entry.promise
    if (reads.get(auth) !== entry || identity !== sessionIdentity(auth) || stamp !== sessionStamp() ||
        signal?.aborted || entry.controller?.signal.aborted) return null
    return data
  } catch (error) {
    if (reads.get(auth) === entry) reads.delete(auth)
    throw error
  }
}
