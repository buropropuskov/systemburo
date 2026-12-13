import { useAuthStore } from '@/stores/auth'
import { useOnboardingStore } from '@/stores/onboarding'
import { usePDConsentStore } from '@/stores/pdConsent'
import { usePasswordChangeStore } from '@/stores/passwordChange'
import { useDeletionsStore } from '@/stores/deletions'
import { apiRequest } from '@/api/client'
import { unsubscribeWebPush } from '@/api/webPush'
import { getCurrentSubscription, unsubscribeLocal } from '@/utils/webPushSubscription'
import { beginLogout, observeSession, sessionStamp } from '@/utils/sessionSync'

async function stopPush(stamp) {
  const sub = await getCurrentSubscription()
  if (!sub || stamp !== sessionStamp()) return
  await unsubscribeWebPush(sub.endpoint)
  if (stamp === sessionStamp()) await unsubscribeLocal(sub)
}

async function requestLogout() {
  const stamp = sessionStamp()
  // На общем устройстве даём отписке время, но не ждём зависшего service worker.
  let timer
  try {
    await Promise.race([
      stopPush(stamp).catch(() => {}),
      new Promise(resolve => { timer = setTimeout(resolve, 2000) }),
    ])
    if (stamp !== sessionStamp()) return false
    const response = await apiRequest('/logout', { method: 'POST', body: '{}', silent: true })
    return response.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export default {
  data: () => ({ sessionClosing: false }),
  created() {
    this.stopSessionSync = observeSession(() => this.leaveSession(false))
  },
  beforeUnmount() {
    this.stopSessionSync?.()
  },
  methods: {
    logout() {
      return this.leaveSession(true)
    },
    async leaveSession(explicit) {
      if (this.sessionClosing) return
      // Снимаем и сам экран, и окна Teleport до любого сетевого ожидания.
      this.sessionClosing = true
      if (explicit) beginLogout()
      const auth = useAuthStore()
      this.closeGlobalSearch()
      this.searchRequested = false
      this.menuUnreadCount = 0
      let confirmed = true
      if (explicit && auth.token) confirmed = await requestLogout()
      auth.clearTokens()
      useOnboardingStore().reset()
      usePDConsentStore().reset()
      usePasswordChangeStore().reset()
      await this.$nextTick()
      if (this.$route.path !== '/') {
        const failure = await this.$router.push('/').catch(() => true)
        if (failure && this.$route.path !== '/') {
          window.location.replace('/')
          return
        }
      }
      this.sessionClosing = false
      if (!confirmed) {
        useDeletionsStore().notify({
          prefix: 'Сервер не подтвердил выход. Данные в браузере скрыты. Для продолжения войдите заново.',
          type: 'warning',
        })
      }
    },
  },
}
