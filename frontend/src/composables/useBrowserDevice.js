import { watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { usePermissionsStore } from '@/stores/permissions'
import { usePasswordChangeStore } from '@/stores/passwordChange'
import { usePDConsentStore } from '@/stores/pdConsent'
import { sessionStamp, sessionIdentity, sessionBlocked } from '@/utils/sessionSync'
import { bindDevice, announceDeviceChange } from '@/api/devices'
import { subscribeWebPush } from '@/api/webPush'
import { getCurrentSubscription, isPushSupported } from '@/utils/webPushSubscription'
import { setPushDelivery } from '@/utils/pushDelivery'

// Панель может закрываться. Её повтор использует ту же сверку, что и вход.
const checks = new WeakMap()
const localDelays = [5000, 10000, 20000]

export function browserPushCheck(auth) {
  return checks.get(auth)
}

// Сверка не запрашивает разрешение и не создаёт новую подписку от имени сменщика.
export function useBrowserDevice() {
  const auth = useAuthStore()
  const permissions = usePermissionsStore()
  const password = usePasswordChangeStore()
  const consent = usePDConsentStore()
  const owner = () => auth.token && permissions.loaded && !permissions.banned &&
    !auth.isImpersonating && !auth.userPayload?.impersonated_by && !password.required &&
    !consent.required ? sessionIdentity(auth) : null

  watch(owner, (id, _, cleanup) => {
    if (!id || sessionBlocked()) return
    const stamp = sessionStamp()
    let disposed = false
    let generation = 0
    let pending
    let binding
    let timer
    let retry = 5000
    let localFailures = 0
    let confirmed = false
    const current = () => !disposed && stamp === sessionStamp() && id === owner() && !sessionBlocked()

    function cancel() {
      generation++
      clearTimeout(timer)
      timer = null
      pending = null
      confirmed = false
      localFailures = 0
      retry = 5000
    }

    // Сервер уже подтвердил подписку. При ошибке хранилища повторяем только запись метки.
    function scheduleMarker(valid) {
      if (!valid()) return
      clearTimeout(timer)
      const delay = localDelays[localFailures++]
      if (delay) timer = setTimeout(check, delay)
    }

    async function reconcile(valid, localOnly) {
      try {
        if (!localOnly) {
          confirmed = false
          const devices = await bindDevice()
          const device = devices.find(item => item.current)
          if (!valid() || !device) return
          // При первом чтении сроки уже запрашивает useSessionTimeout, в том числе
          // для старого входа. Привязка сама по себе не сдвигает эти сроки.
          const listOnly = device.session_active === true && Number.isInteger(device.id) &&
            typeof device.is_personal === 'boolean' &&
            (!binding || (binding.id === device.id && binding.is_personal === device.is_personal))
          binding = device
          announceDeviceChange({ listOnly })
          if (!isPushSupported() || Notification.permission !== 'granted') return
          const registration = await navigator.serviceWorker.getRegistration('/')
          if (!registration || !valid()) return
          // Обновляем и старый worker существующей подписки, даже без открытия настроек.
          await registration.update()
          if (!valid()) return
          const sub = await getCurrentSubscription()
          if (!sub || !valid()) return
          const { p256dh, auth: key } = sub.toJSON().keys || {}
          await subscribeWebPush({ endpoint: sub.endpoint, p256dh, auth: key, auto: true })
          if (!valid()) return
          confirmed = true
          retry = 5000
        }
        if (!valid() || Notification.permission !== 'granted') return
        const saved = await setPushDelivery(true, valid)
        if (!valid()) return
        if (!saved) return scheduleMarker(valid)
        localFailures = 0
        announceDeviceChange({ listOnly: true })
      } catch (error) {
        if (!valid() || [401, 403, 409].includes(error?.status)) return
        timer = setTimeout(check, retry)
        retry = Math.min(60000, retry * 2)
      }
    }

    function check(localOnly = false) {
      if (!current() || pending) return pending
      clearTimeout(timer)
      timer = null
      const seq = generation
      const valid = () => seq === generation && current()
      pending = reconcile(valid, localOnly === true || localFailures > 0).finally(() => {
        if (seq === generation) pending = null
      })
      return pending
    }

    checks.set(auth, {
      // Явный повтор после сверки выбора. Без подтверждения сервера нужна полная проверка.
      check: () => check(confirmed),
      cancel,
      confirm(saved) {
        if (!current()) return
        confirmed = true
        if (!saved) scheduleMarker(current)
      },
    })
    window.addEventListener('online', check)
    cleanup(() => {
      disposed = true
      cancel()
      checks.delete(auth)
      window.removeEventListener('online', check)
    })
    void check()
  }, { immediate: true })
}
