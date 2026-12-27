import { reactive, watch } from 'vue'
import { DEVICE_CHANGED, deviceChangeAffectsSession } from '@/api/devices'
import { useAuthStore } from '@/stores/auth'
import { usePermissionsStore } from '@/stores/permissions'
import { invalidateTab, sessionBlocked, sessionIdentity, sessionStamp } from '@/utils/sessionSync'
import { confirmIfAnyDirty, resolveDirtyConfirm } from '@/utils/dirtyTracker'
import {
  getSessionTimeout, reportSessionActivity, confirmSessionPresence, extendSession,
} from '@/api/sessionTimeout'

const CHANGED = 'buro.session.deadlines'
const ACTIVITY_INTERVAL = 15000
const RETRY = 5000
const inputs = ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart']
const initial = () => ({
  mode: null, timeRemaining: 0, maxTime: 0, busy: false, error: '', verifying: false, leaving: false,
})

// Не используем exp токена доступа: фоновая ротация не продлевает срок работы.
function deadlines(data) {
  const origin = Date.parse(data?.server_time)
  const expires = Date.parse(data?.expires_at)
  const idleStart = data?.idle_warning_at == null ? Infinity : Date.parse(data.idle_warning_at)
  const idleEnd = data?.idle_expires_at == null ? Infinity : Date.parse(data.idle_expires_at)
  const warning = data?.warning_minutes * 60000
  if (!Number.isFinite(origin) || !Number.isFinite(expires) || !Number.isFinite(warning) ||
      warning < 0 || !(idleStart <= idleEnd) || Number.isFinite(idleStart) !== Number.isFinite(idleEnd)) {
    throw new Error('Не удалось определить срок действия сеанса')
  }
  return { origin, expires, warning, idleStart, idleEnd, end: Math.min(expires, idleEnd) }
}

export function useSessionTimeout() {
  const auth = useAuthStore()
  const permissions = usePermissionsStore()
  const state = reactive(initial())
  let perform = () => {}
  const isReadOnly = () => !!(auth.isImpersonating || auth.userPayload?.impersonated_by)
  const owner = () => auth.token && !permissions.banned ? sessionIdentity(auth) + ':' + isReadOnly() : null

  watch(owner, (id, _, cleanup) => {
    Object.assign(state, initial())
    if (!id || sessionBlocked()) return
    const stamp = sessionStamp()
    const readOnly = isReadOnly()
    let disposed = false
    const current = () => !disposed && stamp === sessionStamp() && id === owner() && !sessionBlocked()
    let times
    let pending
    let timer
    let channel
    let nextActivity = 0
    let activityQueued = false
    let syncQueued = false
    let retryAt = Infinity

    // Часы ПК могут отличаться от серверных. Учитываем и сон устройства, и перевод часов назад.
    const now = () => times.origin + Math.max(Date.now() - times.start, performance.now() - times.monotonic)
    function expire() {
      if (!current()) return
      disposed = true
      state.verifying = true
      clearTimeout(timer)
      resolveDirtyConfirm(false)
      invalidateTab() // Общее завершение вкладки без отписки от Push и выхода из других сеансов.
    }

    function tick() {
      clearTimeout(timer)
      if (!current()) return
      let delay = 1000
      if (times) {
        const at = now()
        if (at >= times.end) {
          // Пока вкладка спала, срок мог измениться на сервере. Скрываем и Teleport,
          // но не размонтируем форму до проверки, чтобы сохранить несохранённый ввод.
          state.verifying = true
          if (!pending) void run(getSessionTimeout)
          return
        }
        const idle = !readOnly && at >= times.idleStart
        const renew = !readOnly && at >= times.expires - times.warning
        const mode = idle && (!renew || times.idleEnd <= times.expires) ? 'idle' : renew ? 'renew' : null
        if (state.mode !== mode) state.error = ''
        state.mode = mode
        state.busy = !!mode && !!pending
        if (mode) {
          const until = mode === 'idle' ? times.idleEnd : times.expires
          state.timeRemaining = Math.ceil((until - at) / 1000)
          state.maxTime = Math.max(1, Math.ceil((mode === 'idle' ? times.idleEnd - times.idleStart : times.warning) / 1000))
          activityQueued = false
        }
        delay = Math.min(delay, times.end - at)
      }
      if (!pending && Date.now() >= retryAt) void run(getSessionTimeout)
      else if (!pending && activityQueued && Date.now() >= nextActivity && !document.hidden) {
        void run(reportSessionActivity)
      }
      if (activityQueued && nextActivity > Date.now()) delay = Math.min(delay, nextActivity - Date.now())
      timer = setTimeout(tick, Math.max(1, Math.ceil(delay)))
    }

    // Между вкладками передаём только сигнал перечитать состояние. Ни сроки,
    // ни принадлежность сеанса не принимаем от другой вкладки на доверии.
    function announce() {
      try {
        if (channel) channel.postMessage('changed')
        else localStorage.setItem(CHANGED, String(Date.now()))
      } catch { /* Сверим при возврате на вкладку. */ }
    }
    function sync() {
      if (!current()) return
      if (pending) syncQueued = true
      else void run(getSessionTimeout)
      tick()
    }
    function resume() {
      if (document.hidden) activityQueued = false
      else sync()
    }
    function deviceChanged(event) {
      if (deviceChangeAffectsSession(event)) sync()
    }
    function storage(event) {
      if (event.key === CHANGED) sync()
      else if (event.key === DEVICE_CHANGED) deviceChanged(event)
    }

    async function run(action, finalCheck = false) {
      if (!current() || pending) return
      if (readOnly && action !== getSessionTimeout) return
      const verifyingAtStart = state.verifying || (times && now() >= times.end)
      // Ответ на уже начатый запрос мог устареть, пока другая вкладка продлевала сеанс.
      // После дедлайна допускаем не более одной дополнительной сверки.
      function checkExpiry() {
        state.verifying = true
        if (!finalCheck && (syncQueued || !verifyingAtStart)) syncQueued = true
        else expire()
      }
      const explicit = action === extendSession || action === confirmSessionPresence
      const start = Date.now()
      const monotonic = performance.now()
      const controller = new AbortController()
      pending = controller
      const timeout = setTimeout(() => controller.abort(), 10000)
      const aborted = new Promise((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
      })
      if (state.mode) state.busy = true
      if (explicit) state.error = ''
      if (action === reportSessionActivity) {
        nextActivity = start + ACTIVITY_INTERVAL
        activityQueued = false
      }
      retryAt = Infinity
      try {
        const result = await Promise.race([action(controller.signal), aborted])
        if (!current()) return
        times = { ...deadlines(result), start, monotonic }
        if (now() >= times.end) {
          checkExpiry()
          return
        }
        if (state.verifying && syncQueued && !finalCheck) return
        state.verifying = false
        state.error = ''
        if (action !== getSessionTimeout) announce()
      } catch {
        if (!current()) return
        if (state.verifying || (times && now() >= times.end)) {
          checkExpiry()
          return
        }
        if (explicit) state.error = 'Не удалось подтвердить сеанс. Проверьте соединение и повторите попытку.'
        retryAt = Date.now() + RETRY
      } finally {
        clearTimeout(timeout)
        pending = null
        if (current()) {
          state.busy = false
          if (syncQueued) {
            syncQueued = false
            void run(getSessionTimeout, state.verifying)
          }
          tick()
        }
      }
    }

    function activity(event) {
      if (readOnly || !event.isTrusted || document.hidden || !current() || !times ||
          state.mode || state.verifying || state.leaving || !Number.isFinite(times.idleStart)) return
      if (now() >= times.idleStart || now() >= times.end) {
        tick()
        return
      }
      activityQueued = true
      if (!pending && Date.now() >= nextActivity) void run(reportSessionActivity)
    }
    perform = async (mode, logout) => {
      if (!current() || state.leaving || state.verifying || !state.mode || state.busy) return
      if (logout) {
        state.leaving = true
        try {
          if (await confirmIfAnyDirty() && current() && !state.verifying) await logout()
        } finally {
          if (current()) state.leaving = false
        }
        return
      }
      if (pending || mode !== state.mode) return
      if (now() >= times.end) return tick()
      await run(mode === 'idle' ? confirmSessionPresence : extendSession)
    }

    try {
      if (typeof window.BroadcastChannel === 'function') {
        channel = new window.BroadcastChannel(CHANGED)
        channel.onmessage = sync
      }
    } catch { /* При запрете канала используем событие хранилища. */ }
    window.addEventListener('storage', storage)
    window.addEventListener(DEVICE_CHANGED, deviceChanged)
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
    for (const name of inputs) window.addEventListener(name, activity, { capture: true, passive: true })
    cleanup(() => {
      disposed = true
      perform = () => {}
      clearTimeout(timer)
      pending?.abort()
      channel?.close()
      window.removeEventListener('storage', storage)
      window.removeEventListener(DEVICE_CHANGED, deviceChanged)
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
      for (const name of inputs) window.removeEventListener(name, activity, true)
    })
    void run(getSessionTimeout)
  }, { immediate: true })

  return { state, extend: () => perform('renew'), confirm: () => perform('idle'), logout: fn => perform(null, fn) }
}
