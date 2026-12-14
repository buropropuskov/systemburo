import './utils/browserPolicy'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { vPermissionScope } from './directives/permission-scope'
import { vAuthImage } from './directives/authImage'
import bus from './eventBus'
import { tryRestoreSession } from '@/api/client'
import { useMaintenanceStore } from '@/stores/maintenance'
import { useAuthStore } from '@/stores/auth'
import { useThemeStore } from '@/stores/theme'
import { hasAnyDirty, installBeforeUnloadGuard } from '@/utils/dirtyTracker'
import { initViewportScale } from '@/utils/viewportScale'
import { attachPushNavigationListener } from '@/utils/pushNavigation'
import { useUiStore } from '@/stores/ui'
import { useDeletionsStore } from '@/stores/deletions'
import { installAssetLoadRecovery, isAssetLoadError } from '@/utils/assetLoadRecovery'
import './assets/fonts.css'
import './assets/tokens.css'
import './assets/forms.css'
import './assets/glass-theme.css'
import './assets/hints.css'
import './assets/onboarding.css'
import './assets/responsive-tables.css'
import './assets/admin-responsive.css'
import './assets/tablet.css'
import './assets/passage.css'
import './assets/analytics-panels.css'
import { installClockSync } from '@/utils/serverTime'
import { removeLegacyUserDraft } from '@/utils/removeLegacyUserDraft'
import { sessionStamp, invalidateTab } from '@/utils/sessionSync'

removeLegacyUserDraft()

// Часы интерфейса сверяются с сервером по заголовку Date (#2298): на посту по ним
// смотрят срок пропуска, и часы машины тут доверия не заслуживают.
installClockSync()

const app = createApp(App)
app.config.globalProperties.$bus = bus
app.use(createPinia())
app.directive('permission-scope', vPermissionScope)
app.directive('auth-image', vAuthImage)

// Bootstrap: восстанавливаем сессию из HttpOnly refresh cookie ДО app.use(router).
// Vue Router 4.x триггерит initial navigation синхронно при install - если router
// подключить раньше, guard успеет прочитать пустой authStore.token и редиректнуть
// на /, а наш await tryRestoreSession() применится уже ПОСЛЕ редиректа.
// Silent fail OK: если cookie мёртв, guard штатно отправит на /.
const bootSession = sessionStamp()
await tryRestoreSession()
// Загружаем maintenance-статус до mount - чтобы router.beforeEach guard мог
// сразу решать, пускать ли юзера на любую страницу или отправлять на /maintenance.
// Тему профиля тянем ТУТ ЖЕ и параллельно (#1415): bootstrap-скрипт index.html
// ставит только тему из localStorage, а её на новом устройстве нет - и юзер
// пару секунд видел светлую, пока не приедет профиль. В одной пачке с
// maintenance запрос ничего не удлиняет, зато интерфейс монтируется уже в
// выбранной теме. Гость (нет токена) профиль не запрашивает - там 401.
const boot = [useMaintenanceStore().fetchStatus()]
if (useAuthStore().token) boot.push(useThemeStore().syncFromServer())
await Promise.all(boot)

let markAppReady
const appReady = new Promise((resolve) => { markAppReady = resolve })
installAssetLoadRecovery({
  router, ready: appReady,
  confirm: (options) => useUiStore().confirm(options),
  notify: (options) => useDeletionsStore().notify(options),
  isDirty: hasAnyDirty,
  isConfirmOpen: () => !!useUiStore().confirmState,
  reload: () => window.location.reload(),
})
app.use(router)
// Клик по push-уведомлению у открытой вкладки обрабатывается тут, а не
// перезагрузкой страницы service worker'ом (#974).
attachPushNavigationListener(router)
try {
  await router.isReady()
} catch (error) {
  // Оболочка нужна и при отказе первого route chunk: в ней живёт ConfirmDialog.
  if (!isAssetLoadError(error)) throw error
}
// Между восстановлением сессии и первым показом идёт загрузка настроек и маршрута.
if (bootSession !== sessionStamp()) {
  invalidateTab()
  useAuthStore().clearTokens()
  await router.replace('/')
}
installBeforeUnloadGuard()
app.mount('#app')
markAppReady()
// Масштаб UI под эталон 1440 на больших мониторах - после mount, чтобы корень
// уже существовал и первый zoom применился к готовому дереву.
initViewportScale()
