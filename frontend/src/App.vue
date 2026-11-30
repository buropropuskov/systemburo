<template>
  <div id="app">
    <NavMenu
      v-if="showChrome"
      :is-buropropuskov="isBuropropuskov"
      @logout="logout"
      @update:unread-count="menuUnreadCount = $event"
    />
    <div
      id="main-content"
      class="content"
    >
      <TheHeader
        v-if="showChrome"
        :menu-unread-count="menuUnreadCount"
        class="theheader"
      />
      <router-view
        v-if="!consentBlocking && !passwordChangeBlocking"
        v-slot="{ Component }"
      >
        <transition
          name="page-fade"
          :mode="pageTransitionMode"
          @after-enter="notifyPageLayout"
          @after-leave="notifyPageLayout"
        >
          <component
            :is="Component"
            :key="$route.path"
            class="content__container"
            @login-success="handleSuccessfulLogin"
          />
        </transition>
      </router-view>
      <ScrollTopButton v-if="showChrome" />
    </div>
    <ConfirmDialog />
    <DirtyConfirmModal />
    <PassageRevertModal />
    <DeleteNotifications />
    <OnboardingTour v-if="isAuthenticated && !consentBlocking && !passwordChangeBlocking" />
    <GlobalSearchPanel
      v-if="isAuthenticated && searchRequested"
      :show="searchOpen"
      :query="searchQuery"
      @update:query="searchQuery = $event"
      @close="closeGlobalSearch"
    />
    <ImpersonationBanner v-if="isAuthenticated" />
    <BanOverlay @logout="logout" />
    <PDConsentOverlay
      :active="consentBlocking"
      @logout="logout"
    />
    <ChangePasswordModal
      :show="passwordChangeVisible"
      mandatory
      @changed="onPasswordChanged"
      @logout="logout"
    />
  </div>
</template>

<script>
import { defineAsyncComponent } from 'vue'
import { apiRequest } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { usePermissionsStore } from '@/stores/permissions'
import { useOnboardingStore } from '@/stores/onboarding'
import { usePDConsentStore } from '@/stores/pdConsent'
import { usePasswordChangeStore } from '@/stores/passwordChange'
import { useThemeStore } from '@/stores/theme'
import { isShellHiddenPath } from '@/utils/shellPaths'
import { notifyPageLayout } from '@/utils/pageLayout'
import eventStream from '@/services/eventStream'
import { unsubscribeWebPush } from '@/api/webPush'
import { getCurrentSubscription, unsubscribeLocal } from '@/utils/webPushSubscription'
import NavMenu from './components/NavMenu.vue';
import TheHeader from './components/TheHeader/TheHeader.vue';
import ScrollTopButton from './components/ScrollTopButton.vue';
import ConfirmDialog from './components/ConfirmDialog.vue';
import DirtyConfirmModal from './components/DirtyConfirmModal.vue';
import PassageRevertModal from './components/PassageRevertModal.vue';
import OnboardingTour from './components/onboarding/OnboardingTour.vue';
import ImpersonationBanner from './components/ImpersonationBanner.vue';
import BanOverlay from './components/BanOverlay.vue';
import PDConsentOverlay from './components/PDConsentOverlay.vue';
import ChangePasswordModal from './components/ChangePasswordModal.vue';

export default {
  name: "App",
  components: {
    NavMenu,
    TheHeader,
    ScrollTopButton,
    ConfirmDialog,
    DirtyConfirmModal,
    PassageRevertModal,
    DeleteNotifications: defineAsyncComponent(() => import('./components/DeleteNotifications.vue')),
    GlobalSearchPanel: defineAsyncComponent(() => import('./components/GlobalSearchPanel.vue')),
    OnboardingTour,
    ImpersonationBanner,
    BanOverlay,
    PDConsentOverlay,
    ChangePasswordModal,
  },
  data() {
    return {
      menuUnreadCount: 0,
      // Функция отписки от real-time сигнала бана (scope user:<id>); null пока не подписаны.
      banEventOff: null,
      // userId, на который сейчас стоит подписка бана; держит её синхронной с токеном.
      banSubUserId: null,
      // Панель поиска: признак открытия и строка запроса. Живут в корне -- панель
      // открывают кнопкой из шапки, а показывается она поверх всей страницы.
      searchOpen: false,
      searchRequested: false,
      searchQuery: '',
      // Панель поиска раскрыл онбординг-тур (reveal), а не пользователь -
      // только такую тур и закроет за собой.
      searchOpenedByTour: false,
    }
  },
  computed: {
    isAuthenticated() {
      const authStore = useAuthStore()
      return authStore.isAuthenticated
    },
    isBuropropuskov() {
      const authStore = useAuthStore()
      return authStore.isSuperAdmin
    },
    /**
     * Показывать шапку, навигацию и связанный chrome только когда юзер
     * аутентифицирован и находится не на странице логина/ошибки. Иначе после
     * setTokens() в LoginComponent до router.push('/news')
     * (задержан на 1.5с из-за success-анимации) шапка и меню моргают
     * поверх формы логина. На /500 chrome тоже скрываем - это full-page view.
     * Список путей общий с гейтом согласия - utils/shellPaths.
     */
    showChrome() {
      return this.isAuthenticated
        && !isShellHiddenPath(this.$route.path)
        && !this.consentBlocking
        && !this.passwordChangeBlocking;
    },
    /**
     * Согласие на обработку ПД ещё не дано, а без него доступа нет (#1567):
     * шапка, навигация, страница и онбординг-тур не монтируются, поверх стоит
     * PDConsentOverlay.
     *
     * `resolved` обязателен - без ответа гейта окно на догадке не показываем.
     * Супер-администратор исключён и здесь, и на сервере: с битой настройкой
     * согласия систему всё равно надо чинить через интерфейс. Забаненному
     * показываем блокировку, а не согласие - принять его он всё равно не сможет,
     * серверный гейт бана стоит раньше.
     */
    /**
     * Режим смены страниц: собранное приложение дожидается ухода прежней страницы
     * (out-in), dev-сервер - нет.
     *
     * На dev-сервере Vite переход out-in не отпускает страницу: уход отрабатывает и
     * прежний компонент исчезает, а следующий не монтируется никогда - после входа
     * остаётся пустой экран, и дальнейшие переходы его не оживляют. В собранном
     * приложении этого нет: вход отрабатывает и на мгновенных ответах, и на
     * придержанных. Разница именно между сборкой и dev-сервером, не в нашем коде:
     * симптом держится и без HMR, и с production-режимом dev-сервера, и на чистом
     * дереве зависимостей. Пока причина не найдена, разработка идёт без режима -
     * страницы на четверть секунды накладываются, но экран живой.
     */
    pageTransitionMode() {
      return import.meta.env.DEV ? undefined : 'out-in';
    },
    consentBlocking() {
      const consent = usePDConsentStore()
      return this.isAuthenticated
        && !this.isBuropropuskov
        && !this.isBanned
        && consent.resolved
        && consent.required
        && !isShellHiddenPath(this.$route.path);
    },
    /**
     * Система обязала задать свой пароль вместо присланного письмом (#1911):
     * шапка, навигация, страница и тур не монтируются, поверх стоит несъёмное окно
     * смены пароля. Флаг поднимается маркером отказа из api/client.js - серверный
     * гейт всё равно отвечает 403 на всё, кроме смены пароля, и без окна человек
     * видел бы пустой экран.
     *
     * Забаненному показываем блокировку, а не смену пароля: менять пароль ему
     * незачем, и серверная проверка блокировки стоит раньше гейта.
     */
    passwordChangeBlocking() {
      return this.isAuthenticated
        && !this.isBanned
        && usePasswordChangeStore().required
        && !isShellHiddenPath(this.$route.path);
    },
    passwordChangeVisible() {
      const consent = usePDConsentStore()
      // Блокировка остаётся активной, пока окно ждёт завершения согласия.
      return this.passwordChangeBlocking
        && (this.isBuropropuskov || (consent.resolved && !consent.required));
    },
    isBanned() {
      return usePermissionsStore().banned
    },
    /** Сигнал раскрытия свёрнутого узла от онбординг-тура - см. watch ниже. */
    onboardingReveal() {
      return useOnboardingStore().revealOpen
    },
    /**
     * ID залогиненного пользователя - scope адресного real-time сигнала бана;
     * null без токена. Реактивен к token (userPayload = decodeToken(token)):
     * логин, logout и истечение сессии в client.js (сброс токена в обход
     * logout()) двигают watch и переключают подписку.
     */
    banScopeUserId() {
      const authStore = useAuthStore()
      return authStore.token ? (authStore.userPayload?.user_id || null) : null
    }
  },
  watch: {
    searchOpen(open) {
      if (open) this.searchRequested = true;
    },
    // Держим подписку бана синхронной с залогиненным юзером: смена/сброс токена
    // (логин/logout/истечение сессии/смена юзера в той же вкладке) -> пере-подписка.
    banScopeUserId() {
      this.reconcileBanSubscription()
    },
    /**
     * Реактивная блокировка: как только permissions-стор узнаёт о бане
     * (на навигации/загрузке), уводим юзера в ЛК - единственную доступную
     * забаненному страницу. BanOverlay поверх неё блокирует взаимодействие.
     * router-guard делает то же на навигации; здесь - для случая, когда бан
     * прилетел без смены маршрута.
     */
    isBanned(banned) {
      if (banned && this.isAuthenticated && this.$route.name !== 'Account') {
        this.$router.push('/personal-cabinet').catch(() => {})
      }
    },
    /**
     * Онбординг просит показать панель сквозного поиска (reveal.open). Закрываем
     * только то, что открыли сами: панель, открытую пользователем, тур не трогает.
     */
    onboardingReveal(target) {
      if (target === 'search-panel') {
        // Флаг ставим и когда панель уже открыта: на шаге про поиск ею
        // распоряжается тур, кто бы её ни открыл. Иначе панель, открытая
        // человеком по просьбе предыдущего шага, оставалась висеть поверх
        // следующих шагов.
        this.searchOpenedByTour = true
        if (!this.searchOpen) this.openGlobalSearch()
      } else if (this.searchOpenedByTour) {
        this.searchOpenedByTour = false
        this.closeGlobalSearch()
      }
    }
  },
  created() {
    // tryRestoreSession вызывается в main.js ДО mount - auth уже hydrated.
    // Здесь остаётся только загрузить permissions и userTypeCode если юзер залогинен.
    const authStore = useAuthStore()
    if (authStore.token) {
      const permissionsStore = usePermissionsStore()
      permissionsStore.fetchPermissions()
      authStore.loadUserTypeCode()
      usePDConsentStore().refresh()
      // Тему профиля здесь НЕ запрашиваем: её тянет main.js до mount, иначе
      // интерфейс успевал отрисоваться в чужой/светлой теме (#1415).
    }
    // Подписка на бан для восстановленной при старте сессии; дальше её ведёт
    // watch(banScopeUserId) на смену токена.
    this.reconcileBanSubscription()
    window.addEventListener('keydown', this.onGlobalSearchHotkey)
    this.$bus?.on?.('global-search:open', this.openGlobalSearch)
  },
  beforeUnmount() {
    this.teardownBanSubscription()
    window.removeEventListener('keydown', this.onGlobalSearchHotkey)
    this.$bus?.off?.('global-search:open', this.openGlobalSearch)
  },
  methods: {
    notifyPageLayout,
    openGlobalSearch() {
      if (this.isAuthenticated) this.searchOpen = true
    },
    /** Закрытие чистит запрос: следующий поиск начинается с чистого листа. */
    closeGlobalSearch() {
      this.searchOpen = false
      this.searchQuery = ''
      this.searchOpenedByTour = false
    },
    /**
     * Ctrl+K (Cmd+K на маке) -- общепринятое сочетание для поиска по приложению.
     * Открывает и закрывает панель поиска; курсор ставится в её поле.
     * preventDefault обязателен: в Firefox сочетание уводит фокус в адресную строку.
     */
    onGlobalSearchHotkey(e) {
      if (e.key !== 'k' && e.key !== 'K' && e.key !== 'л' && e.key !== 'Л') return
      if (!e.ctrlKey && !e.metaKey) return
      if (!this.isAuthenticated) return
      e.preventDefault()
      this.searchOpen = !this.searchOpen
    },
    /**
     * Приводит подписку на адресный real-time сигнал бана (scope user:<id>, #840)
     * в соответствие с текущим залогиненным юзером. Прилетевший
     * user.banned/user.unbanned -> fetchPermissions(true): force ОБЯЗАТЕЛЕН -
     * без него свежие (<30с) права коротят вызов в no-op и бан не всплывёт;
     * fetchPermissions ставит и флаг banned (баннер ЧС + watch уводит в ЛК), и
     * набор прав (пустой при бане -> все can() false, UI блокируется) - без
     * ожидания навигации/опроса. Идемпотентна: тот же userId -> no-op.
     */
    reconcileBanSubscription() {
      const userId = this.banScopeUserId
      if (userId === this.banSubUserId) return
      this.teardownBanSubscription()
      if (!userId) return
      eventStream.connect()
      this.banEventOff = eventStream.subscribe(`user:${userId}`, () => {
        return usePermissionsStore().fetchPermissions(true)
      }, { fallback: true })
      this.banSubUserId = userId
    },
    teardownBanSubscription() {
      if (this.banEventOff) {
        this.banEventOff()
        this.banEventOff = null
        eventStream.disconnect()
      }
      this.banSubUserId = null
    },
    /** Окно уже обновило права, текущая сессия сохранена: снимаем локальный гейт. */
    onPasswordChanged() {
      usePasswordChangeStore().reset()
    },

    handleSuccessfulLogin(tokenData) {
      const authStore = useAuthStore()
      authStore.setTokens(tokenData.token)
      const permissionsStore = usePermissionsStore()
      permissionsStore.fetchPermissions()
      authStore.loadUserTypeCode()
      useThemeStore().syncFromServer()
      // force: в этой вкладке до логина уже мог отвечать гейт другого юзера
      // (или гостя) - без force свежий resolved закоротил бы запрос в no-op.
      usePDConsentStore().refresh(true)
      // Подписку на бан для нового токена ставит watch(banScopeUserId).
    },

    async logout() {
      const authStore = useAuthStore()
      // Явный выход снимает push-подписку этого устройства (#974): иначе на
      // общем компьютере следующий вошедший увидит в системных уведомлениях
      // заголовки чужих заявок. Протухание токена (не через эту кнопку) push
      // намеренно НЕ трогает - там подписка обязана пережить сессию.
      try {
        const subscription = await getCurrentSubscription()
        if (subscription) {
          await unsubscribeWebPush(subscription.endpoint)
          await unsubscribeLocal(subscription)
        }
      } catch {
        // best-effort: не блокируем выход из-за push - подписка просто
        // останется висеть до следующей ручной отписки в настройках.
      }
      try {
        if (authStore.token) {
          await apiRequest("/logout", { method: "POST", body: '{}' });
        }
      } catch {
        // сеть упала - всё равно чистим клиент
      } finally {
        // clearTokens обнуляет banScopeUserId -> watch снимет подписку на бан.
        authStore.clearTokens()
        const permissionsStore = usePermissionsStore()
        permissionsStore.clearPermissions()
        // Снять онбординг-тур, если он был активен - иначе overlay driver.js
        // останется висеть поверх страницы логина.
        useOnboardingStore().reset()
        // Иначе окно согласия предыдущего юзера осталось бы висеть поверх формы
        // входа, а следующий увидел бы чужую редакцию текста.
        usePDConsentStore().reset()
        // Иначе требование сменить пароль вышедшего осталось бы висеть окном
        // поверх формы входа и досталось бы следующему на этом устройстве.
        usePasswordChangeStore().reset()
        if (this.$route.path !== '/') {
          this.$router.push("/");
        }
      }
    },
  },
};
</script>

<style>
* {
    font-family: 'Montserrat', sans-serif;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    scroll-behavior: smooth;
    /* Убираем серую вспышку при тапе на iOS - наши hover/active стили
     * уже дают visual feedback. */
    -webkit-tap-highlight-color: transparent;
}

/* Отключаем pull-to-refresh на мобильных - наша логика обновления
 * через явные кнопки "Обновить", не через свайп. */
html, body {
    overscroll-behavior-y: contain;
}

::-webkit-scrollbar {
  width: 0;
}

/*
 * Контент на desktop заходит на 25px под рельс NavMenu. Переменную --nav-ml
 * выставляет NavMenu по персистентному состоянию (свёрнут 25 / пин 120 / hide 0);
 * hover-разворот оверлеит контент и margin не меняет. До 1024 включительно
 * NavMenu - burger-drawer, margin не нужен: рельс разворачивается по наведению,
 * а на планшете наведения нет, поэтому там та же навигация, что на телефоне.
 */
@media (min-width: 1367px) and (hover: hover) {
  body.auth-active #app {
    margin-left: var(--nav-ml, 25px);
    transition: margin-left 0.25s cubic-bezier(0.4, 0, 0.2, 1);
  }
}

body:not(.auth-active) #app {
  margin-left: 0;
}

/*
 * Потолок ширины контента на авторизованных страницах (chrome показан).
 * Основную работу на больших мониторах делает масштаб под эталон 1440
 * (utils/viewportScale.js); этот кап - страховка для ультрашироких/мультимонитора,
 * где масштаб упёрся в MAX_ZOOM и контент иначе растянулся бы на всю ширину.
 * Login/ошибки идут без auth-active и остаются full-bleed (их фон на всю ширину).
 */
/* Контент заполняет всю доступную ширину без центрирования (по требованию:
 * никаких боковых полей и центровки). Масштаб под большие экраны делает
 * utils/viewportScale.js; ограничивать ширину контейнером не нужно. */
body.auth-active .content__container {
  width: 100%;
}

/* На мобилке шапка (TheHeader) - position:sticky;top:0, т.е. ОСТАЁТСЯ В ПОТОКЕ и сама
   занимает свою высоту: резервировать её padding'ом НЕ нужно (иначе двойной отступ).
   Раньше шапка была fixed и высота компенсировалась здесь, но fixed рассинхронизировался
   со второй закреплённой шапкой Центра (sticky) при сворачивании адресной строки -
   обе прыгали. Подробности - в мобильном @media TheHeader.vue. */

/* Блокировка body-scroll пока mobile drawer открыт */
body.nav-drawer-open {
  overflow: hidden;
}

/* Включает анимацию transition между length и intrinsic-значениями (auto / max-content)
   для width/height/max-width/min-width. Без этого схлопывание столбца таблицы
   через max-width: 0 -> auto обратно не анимируется и даёт визуальный скачок
   при выключении "Увеличенного режима". Chromium 129+, Firefox 132+, Safari 18+. */
:root {
  interpolate-size: allow-keywords;
}

.blue {
  color: var(--accent-text);
}

.red {
  color: var(--danger-text);
}

.page-fade-enter-active {
  transition: opacity 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}
.page-fade-leave-active {
  transition: opacity 0.15s cubic-bezier(0.4, 0, 0.2, 1);
}

/*
 * Mobile bottom-sheet паттерн для всех модалок с классами
 * .modal-overlay > .modal-content. До 900px модалка прилипает к низу
 * экрана, ширина 100%, высота - по контенту (короткие confirmations
 * не тянутся на весь экран). Длинные модалки получают internal scroll
 * до 90dvh. !important нужен потому что большинство использует scoped.
 */
/* Лист вместо окна - контракт ТЕЛЕФОНА (эталон §3), и порог у него 767.98.
 *
 * До этого лист включался до 899.98, и на планшете в портрете окно превращалось в
 * растянутую мобилку: на 768 «Выбор существующих сотрудников» занимал всю ширину
 * экрана, прижимался к нижнему краю и оставлял сверху 561px пустоты - при том, что
 * на 1024 то же окно выглядит нормальным диалогом 900x472 по центру. Планшет
 * получает диалог; геометрию он считает сам, как на десктопе.
 */
@media (max-width: 767.98px) {
  .modal-overlay,
  .rpm-overlay,
  .gpm-overlay {
    padding: 0 !important;
    align-items: flex-end !important;
    /* Нативный dvh: композитор прибивает высоту к видимой области без reflow-лага,
       JS-синхронизация вьюпорта не нужна (#1097 R5-S2/S3). */
    top: 0 !important;
    height: 100dvh !important;
    bottom: auto !important;
  }

  .modal-content,
  .rpm-modal,
  .gpm-modal {
    width: 100vw !important;
    max-width: 100vw !important;
    min-width: 100vw !important;
    max-height: 90dvh !important;
    border-radius: 16px 16px 0 0 !important;
    margin: 0 !important;
    overflow-y: auto !important;
    /* Плавный выезд снизу-вверх для всех модалок с базовым паттерном .modal-content.
       Специфичность (0,1,0) - модалки с собственной scoped-анимацией сохраняют свою.
       fill-mode: backwards (НЕ both) - иначе финальный translateY(0) анимации залипает
       и перебивает inline-transform свайпа (лист не тянется за пальцем). backwards даёт
       кадр 'from' до старта (без мигания) и отпускает transform после - свайп работает. */
    animation: app-sheet-up 0.34s cubic-bezier(0.32, 0.72, 0, 1) backwards;
  }

  /* Окна со своим классом вместо .modal-content (.role-modal, .nf-modal, .group-modal,
     окна историй справочников - таких в проекте больше тридцати) прижимаются к низу
     правилом оверлея выше, но геометрию листа не получают: на телефоне у них
     оставался десктопный радиус 30px там, где у соседей 16. Скругление задаём всем
     прямым потомкам затемнения - ширину и высоту не трогаем, их окна считают сами.
     Полноэкранные карточки (`.modal-wrapper` - Т/С, сотрудник, транспорт) исключены
     намеренно: они занимают экран целиком, и скруглённые углы у самого края читаются
     как брак - именно это в эпике #1097 звучало от владельца словом «уголки». */
  :is(.modal-overlay, .rpm-overlay, .gpm-overlay) > *:not(.modal-content):not(.modal-wrapper) {
    border-radius: 16px 16px 0 0 !important;
    max-width: 100vw !important;
  }

  /* Шапка листа компактная. У окон админки она рисуется по десктопным меркам и
     съедает до 79px высоты (замер на «Типах пользователей»), тогда как эталонная
     шапка листа занимает 53. На маленьком экране это разница в две строки формы. */
  :is(.modal-overlay, .rpm-overlay, .gpm-overlay) .modal-header {
    padding: 10px 16px !important;
  }

  :is(.modal-overlay, .rpm-overlay, .gpm-overlay) .modal-header h3,
  :is(.modal-overlay, .rpm-overlay, .gpm-overlay) .modal-header .modal-title {
    font-size: 16px !important;
  }

  /* Футер окна прав: подпись про 30 секунд ужималась в колонку из пяти слов, потому
     что делила строку с двумя кнопками. Разрешаем перенос. */
  .rpm-foot,
  .gpm-foot {
    flex-wrap: wrap !important;
    row-gap: 10px !important;
  }

}

/* Эти два правила не про геометрию листа и потому живут до 899.98, а не до 767.98:
   тач-таргеты нужны и планшету, а зум по фокусу поля iPad делает так же, как iPhone. */
@media (max-width: 899.98px) {
  /* Тач-таргеты внутри окон. Скоупить их на раздел нельзя: окно телепортируется в
     <body> и вне корня раздела оказывается, поэтому правило висит на самом окне.
     Обход находил «Отмену» 34px и крестики 22-30px - по ним трудно попасть пальцем.
     Значение минимальное (36px, норма компактного контрола проекта), высоту кнопок
     оно не выравнивает и раскладку футера не трогает. */
  :is(.modal-overlay, .rpm-overlay, .gpm-overlay, .base-modal-overlay) .lk-button,
  :is(.modal-overlay, .rpm-overlay, .gpm-overlay, .base-modal-overlay) .base-dropdown__button {
    min-height: 36px !important;
  }

  :is(.modal-overlay, .rpm-overlay, .gpm-overlay, .base-modal-overlay) .modal-close {
    min-width: 36px !important;
    min-height: 36px !important;
  }

}

/* Поля обоих семейств окон: iOS увеличивает страницу при фокусе текста мельче
   16px. Сенсорный планшет нуждается в этом и в альбомной ориентации >900px. */
@media (max-width: 899.98px), (pointer: coarse) {
  :is(.modal-overlay, .base-modal-overlay, .rpm-overlay, .gpm-overlay) input:where(
    :not([type]), [type="text"], [type="search"], [type="email"], [type="password"],
    [type="tel"], [type="url"], [type="number"], [type="date"], [type="time"], [type="datetime-local"]
  ),
  :is(.modal-overlay, .base-modal-overlay, .rpm-overlay, .gpm-overlay) textarea,
  :is(.modal-overlay, .base-modal-overlay, .rpm-overlay, .gpm-overlay) select {
    font-size: 16px !important;
  }
}

@keyframes app-sheet-up {
  from {
    transform: translateY(100%);
  }
  to {
    transform: translateY(0);
  }
}
.page-fade-enter-from,
.page-fade-leave-to {
  opacity: 0;
}
</style>
