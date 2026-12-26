// Между вкладками передаём только тип события и случайную метку.
// Данные учётной записи, токены и введённые значения остаются в текущей вкладке.
const KEY = 'buro.session.event'
const HOLD = 'buro.session.hold'
let channel
let notify
let last
let blocked = false
let memoryOnly = false
let generation = 0

export function sessionIdentity(auth) {
  const user = auth.userPayload
  return JSON.stringify([!!auth.token, user?.sid, user?.session_user_id, user?.user_id,
    user?.impersonated_by, auth.impersonation?.id])
}

function read() {
  if (memoryOnly) return last || ''
  try { return localStorage.getItem(KEY) || '' } catch { return last || 'out:unavailable' }
}

function holdTab(value) {
  blocked = value
  try {
    if (value) sessionStorage.setItem(HOLD, '1')
    else sessionStorage.removeItem(HOLD)
  } catch { /* В ограниченном режиме остаётся блокировка в памяти. */ }
}

export function sessionStamp() {
  return generation + ':' + read()
}

export function sessionBlocked() {
  if (blocked || read().startsWith('out:')) return true
  try { return sessionStorage.getItem(HOLD) === '1' } catch { return false }
}

function publish(kind) {
  const id = crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  const marker = kind + ':' + id
  last = marker
  generation++
  try {
    localStorage.setItem(KEY, marker)
    memoryOnly = false
  } catch { memoryOnly = true }
  try { channel?.postMessage(marker) } catch { /* остаётся событие хранилища */ }
}

export function beginLogout() {
  holdTab(true)
  publish('out')
}

export function announceLogin() {
  holdTab(false)
  publish('in')
}

export function invalidateTab(fromPeer = false) {
  holdTab(true)
  generation++
  notify?.(fromPeer)
}

// До монтирования приложения клиент сам очищает токены и открывает вход.
export function invalidateObservedTab() {
  if (!notify) return false
  invalidateTab()
  return true
}

export function observeSession(onChange) {
  notify = onChange
  last = read()
  function receive(marker) {
    if (!marker || marker === last || !/^(in|out):(?:[\da-f-]{36}|[\da-f]{32})$/.test(marker)) return
    last = marker
    invalidateTab(true)
  }
  function reconcile() { receive(read()) }
  function onStorage(event) {
    if (event.key === KEY) reconcile()
  }
  try {
    if (typeof window.BroadcastChannel === 'function') {
      channel = new window.BroadcastChannel(KEY)
      channel.onmessage = ({ data }) => {
        let marker
        try { marker = localStorage.getItem(KEY) } catch { /* канал без хранилища */ }
        receive(memoryOnly || !marker ? data : marker)
      }
    }
  } catch { /* События хранилища работают и без канала. */ }
  window.addEventListener('storage', onStorage)
  window.addEventListener('pageshow', reconcile)
  window.addEventListener('focus', reconcile)
  document.addEventListener('visibilitychange', reconcile)
  return () => {
    window.removeEventListener('storage', onStorage)
    window.removeEventListener('pageshow', reconcile)
    window.removeEventListener('focus', reconcile)
    document.removeEventListener('visibilitychange', reconcile)
    channel?.close()
    channel = null
    notify = undefined
  }
}
