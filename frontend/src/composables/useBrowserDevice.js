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
    let pending = false
    let binding
    let timer
    let retry = 5000
    const current = () => !disposed && stamp === sessionStamp() && id === owner() && !sessionBlocked()

    async function reconcile() {
      if (!current() || pending) return
      clearTimeout(timer)
      pending = true
      try {
        const devices = await bindDevice()
        const device = devices.find(item => item.current)
        if (!current() || !device) return
        // При первом чтении сроки уже запрашивает useSessionTimeout, в том числе
        // для старого входа. Привязка сама по себе не сдвигает эти сроки.
        const listOnly = device.session_active === true && Number.isInteger(device.id) &&
          typeof device.is_personal === 'boolean' &&
          (!binding || (binding.id === device.id && binding.is_personal === device.is_personal))
        binding = device
        announceDeviceChange({ listOnly })
        if (!isPushSupported() || Notification.permission !== 'granted') return
        const registration = await navigator.serviceWorker.getRegistration('/')
        if (!registration || !current()) return
        // Обновляем и старый worker существующей подписки, даже без открытия настроек.
        await registration.update()
        if (!current()) return
        const sub = await getCurrentSubscription()
        if (!sub || !current()) return
        const { p256dh, auth: key } = sub.toJSON().keys || {}
        await subscribeWebPush({ endpoint: sub.endpoint, p256dh, auth: key, auto: true })
        if (current() && await setPushDelivery(true, current)) announceDeviceChange({ listOnly: true })
        retry = 5000
      } catch (error) {
        if (!current() || [401, 403, 409].includes(error?.status)) return
        timer = setTimeout(reconcile, retry)
        retry = Math.min(60000, retry * 2)
      } finally {
        pending = false
      }
    }
    window.addEventListener('online', reconcile)
    cleanup(() => {
      disposed = true
      clearTimeout(timer)
      window.removeEventListener('online', reconcile)
    })
    void reconcile()
  }, { immediate: true })
}
