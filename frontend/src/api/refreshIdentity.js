import { decodeToken } from '@/stores/auth'
import { invalidateTab, sessionBlocked, sessionIdentity, sessionStamp } from '@/utils/sessionSync'
import { API_BASE_URL } from './transport'

let inFlight = null

export function requestIdentity(auth) {
  return JSON.stringify([sessionStamp(), sessionIdentity(auth), auth.userPayload ? null : auth.token])
}

function assertCurrent(flight) {
  if (flight.signal.aborted || inFlight !== flight || sessionBlocked() || requestIdentity(flight.auth) !== flight.identity) {
    throw new Error('refresh: session changed')
  }
}

// Обновление по cookie возвращает владельца сеанса. В режиме замещения это
// разрешено только при явном возврате к администратору, без повтора чужого запроса.
function matchesSession(auth, next, returnToActor) {
  if (!Number.isSafeInteger(next?.user_id) || next.user_id < 1 || next.impersonated_by != null) return false
  if (next.session_user_id != null && next.session_user_id !== next.user_id) return false
  if (!auth.token) return !returnToActor
  const current = auth.userPayload
  const owner = returnToActor ? current?.impersonated_by : current?.user_id
  if (next.user_id !== owner || (current.session_user_id != null && current.session_user_id !== owner)) return false
  // У старых маркеров замещения мог отсутствовать sid.
  return (returnToActor && !current.sid) || current.sid === next.sid
}

// Сбой базы не завершает сессию (#2016). Только 401 означает отзыв refresh token.
const REFRESH_RETRY_DELAYS_MS = [500, 1500]

async function performRefresh(flight) {
  const { auth, returnToActor } = flight
  for (let attempt = 0; ; attempt++) {
    assertCurrent(flight)
    const response = await fetch(`${API_BASE_URL}/refresh-token`, {
      signal: flight.signal,
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: '{}',
    })
    assertCurrent(flight)
    if (response.ok) {
      const body = await response.json()
      assertCurrent(flight)
      const data = body && typeof body === 'object' && 'success' in body ? body.data : body
      const next = decodeToken(data?.token)
      if (!next) throw new Error('refresh: malformed response')
      if (!matchesSession(auth, next, returnToActor)) {
        if (auth.token) invalidateTab()
        throw new Error('refresh: different session')
      }
      auth.setTokens(data.token)
      return data.token
    }
    if (response.status === 401 || attempt === REFRESH_RETRY_DELAYS_MS.length) {
      const error = new Error(`refresh failed: ${response.status}`)
      error.sessionInvalid = response.status === 401
      throw error
    }
    await new Promise(resolve => setTimeout(resolve, REFRESH_RETRY_DELAYS_MS[attempt]))
  }
}

export function ensureRefreshed(auth, returnToActor = false) {
  // При завершении замещения UI уже снял флаг, но токен всё ещё принадлежит цели.
  if (sessionBlocked() || auth.isImpersonating || (auth.userPayload?.impersonated_by != null) !== returnToActor) {
    throw new Error('refresh: unavailable')
  }
  const identity = requestIdentity(auth)
  if (inFlight?.auth === auth && inFlight.identity === identity) return inFlight.promise
  // Общий запрос переживает отмену одного потребителя, но имеет свой предел.
  const controller = new AbortController()
  const flight = { auth, identity, returnToActor, signal: controller.signal }
  inFlight = flight
  let timer
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('refresh: timeout'))
    }, 10000)
  })
  flight.promise = Promise.race([performRefresh(flight), limit]).finally(() => {
    clearTimeout(timer)
    if (inFlight === flight) inFlight = null
  })
  return flight.promise
}
