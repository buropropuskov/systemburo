import { useAuthStore } from '@/stores/auth'
import { useOnboardingStore } from '@/stores/onboarding'
import { usePDConsentStore } from '@/stores/pdConsent'
import { usePasswordChangeStore } from '@/stores/passwordChange'
import { useDeletionsStore } from '@/stores/deletions'
import { apiRequest } from '@/api/client'
import { closePushNotifications } from '@/utils/webPushSubscription'
import { setPushDelivery } from '@/utils/pushDelivery'
import { beginLogout, observeSession, sessionStamp } from '@/utils/sessionSync'

async function stopPush(current) {
  let timer
  try {
    const cleanup = Promise.allSettled([
      closePushNotifications(current),
      setPushDelivery(false, current),
    ])
    return await Promise.race([
      cleanup.then(([cards, sub]) => cards.status === 'fulfilled' && sub.status === 'fulfilled' && sub.value),
      new Promise(resolve => {
        timer = setTimeout(() => {
          resolve(false)
        }, 2000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function requestLogout() {
  try {
    const response = await apiRequest('/logout', { method: 'POST', body: '{}', silent: true })
    return response.ok
  } catch {
    return false
  }
}

export default {
  data: () => ({ sessionClosing: false }),
  created() {
    this.stopSessionSync = observeSession(fromPeer => this.leaveSession(false, fromPeer))
  },
  beforeUnmount() {
    this.stopSessionSync?.()
  },
  methods: {
    logout() {
      return this.leaveSession(true)
    },
    async leaveSession(explicit, fromPeer = false) {
      if (this.sessionClosing) return
      // Снимаем и сам экран, и окна Teleport до любого сетевого ожидания.
      this.sessionClosing = true
      if (explicit) beginLogout()
      const auth = useAuthStore()
      this.closeGlobalSearch()
      this.searchRequested = false
      this.menuUnreadCount = 0
      const stamp = sessionStamp()
      const current = () => stamp === sessionStamp()
      // При входе сменщика очистку уже выполняет его вкладка. В старой
      // вкладке не затрагиваем карточки, пришедшие новому владельцу.
      if (!explicit && !fromPeer) void Promise.resolve(closePushNotifications(current)).catch(() => {})
      const pushStopped = !explicit || await stopPush(current)
      const confirmed = !explicit || !auth.token || !current() || await requestLogout()
      // После подтверждения сервер решает, разрешена ли фоновая доставка.
      // При обрыве связи запрет остаётся до сверки на следующем входе.
      if (explicit && confirmed && auth.token && current() && pushStopped) await setPushDelivery(true, current)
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
      if (current() && (!confirmed || !pushStopped)) {
        const warning = []
        if (!confirmed) warning.push('Сервер не подтвердил выход. Данные в браузере скрыты. Для продолжения войдите заново.')
        if (!pushStopped) warning.push('Не удалось подтвердить приостановку уведомлений на этом устройстве.')
        useDeletionsStore().notify({ prefix: warning.join(' '), type: 'warning' })
      }
    },
  },
}
