import { useAuthStore } from '@/stores/auth'
import { useOnboardingStore } from '@/stores/onboarding'
import { usePDConsentStore } from '@/stores/pdConsent'
import { usePasswordChangeStore } from '@/stores/passwordChange'
import { useDeletionsStore } from '@/stores/deletions'
import { apiRequest } from '@/api/client'
import { unsubscribeWebPush } from '@/api/webPush'
import { closePushNotifications, getCurrentSubscription, unsubscribeLocal } from '@/utils/webPushSubscription'
import { beginLogout, observeSession, sessionStamp } from '@/utils/sessionSync'

async function stopSubscription(current, signal, hasToken) {
  const sub = await getCurrentSubscription()
  if (!sub || !current()) return true
  // Снимаем именно полученную подписку. Ответ сети не должен запускать действий
  // в браузере — к тому времени за компьютером может быть другой сотрудник.
  const [local, server] = await Promise.allSettled([
    unsubscribeLocal(sub),
    hasToken && !signal.aborted && unsubscribeWebPush(sub.endpoint, signal),
  ])
  return local.status === 'fulfilled' && local.value !== false &&
    server.status === 'fulfilled' && server.value !== false
}

async function stopPush(current, hasToken) {
  const controller = new AbortController()
  let timer
  try {
    const cleanup = Promise.allSettled([
      closePushNotifications(current),
      stopSubscription(current, controller.signal, hasToken),
    ])
    return await Promise.race([
      cleanup.then(([cards, sub]) => cards.status === 'fulfilled' && sub.status === 'fulfilled' && sub.value),
      new Promise(resolve => {
        timer = setTimeout(() => {
          controller.abort()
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
      const stamp = sessionStamp()
      const current = () => stamp === sessionStamp()
      const pushStopped = !explicit || await stopPush(current, Boolean(auth.token))
      const confirmed = !explicit || !auth.token || !current() || await requestLogout()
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
        if (!pushStopped) warning.push('Не удалось подтвердить отключение уведомлений на этом устройстве.')
        useDeletionsStore().notify({ prefix: warning.join(' '), type: 'warning' })
      }
    },
  },
}
