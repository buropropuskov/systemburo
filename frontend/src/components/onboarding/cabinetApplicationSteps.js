/**
 * Шаги личного кабинета про СВОЮ заявку: строка списка, карточка и действия над
 * ней. Вынесены из `onboardingSteps.js` отдельным сегментом - они про один и тот
 * же экран и появились вместе.
 *
 * Проходят их все одинаково. У человека без своих заявок список и карточка на
 * время тура наполняются примерной заявкой (см. demoBackend.js): интерфейс
 * настоящий, данные выдуманные, после тура всё возвращается к живым.
 *
 * @type {Array<object>} формат шага - см. JSDoc в onboardingSteps.js
 */
export const cabinetApplicationSteps = [
  {
    id: 'cabinet-download',
    route: '/personal-cabinet',
    element: '[data-testid="ob-application-download"]',
    title: 'Скачать бланки',
    description:
      'Кнопка «Скачать» в строке заявки открывает окно «Актуальные бланки»: заполненные бланки можно взять по одному или все разом. Она есть только у заявок, для вложений которых бланки настроены.',
    // Кнопки нет у заявок без бланков; на телефоне её убрали из строки - там
    // скачивание живёт в самой карточке.
    dataPrerequisite: 'cabinet-list',
    dataOwner: 'cabinet-list',
    dataAvailability: 'blank',
    optional: false,
    side: 'left',
  },
  {
    // Показываем строку до открытия карточки: иначе окно появляется само собой
    // и человек не понимает, откуда оно взялось.
    id: 'cabinet-application-row',
    route: '/personal-cabinet',
    element: '[data-testid="ob-application-row"]',
    title: 'Откройте заявку',
    description: 'Клик по строке открывает карточку заявки - всё о ней в одном окне. Нажмите на любую или просто идите дальше: следующим шагом откроем первую сами.',
    // Человек может нажать на строку прямо сейчас - тогда карточка появится
    // поверх подсвеченной строки, и тур обязан перейти к рассказу о ней сам,
    // иначе подсветка останется под открытым окном.
    advanceWhen: '[data-testid="ob-detail-card"]',
    optional: true,
    side: 'bottom',
  },
  {
    id: 'detail-opened',
    route: '/personal-cabinet',
    // Карточка целиком, а не её шапка: шаг знакомит с окном, и подсвеченная
    // полоска сверху читалась как «тур показывает заголовок».
    element: '[data-testid="ob-detail-card"]',
    title: 'Вот ваша заявка',
    description: 'Окно заявки: сверху - номер, дата подачи и действия над ней; ниже - состав заявки и её согласование. Закрывается крестиком справа или клавишей Esc.',
    // У нового пользователя заявок нет, открывать нечего - тогда шаг показывается
    // со скриншотом-примером вместо подсветки, а не выпадает молча вместе со всем
    // сегментом карточки.
    demo: 'applicationDetail',
    optional: true,
    side: 'bottom',
    reveal: { open: 'first-application' },
  },
  {
    id: 'detail-status',
    route: '/personal-cabinet',
    element: '[data-testid="ob-detail-status"]',
    title: 'Статус и согласующие',
    description:
      'Блок «Согласование заявки» показывает, на какой стадии заявка, а если у неё есть согласующие - список «Ответственные за согласование»: у каждого свой статус и комментарий. Помеченные «Обязательно» решают судьбу заявки: без их согласия принять её в работу нельзя.',
    optional: true,
    side: 'left',
    reveal: { open: 'first-application' },
  },
  {
    id: 'detail-status-section',
    route: '/personal-cabinet',
    // Как в туре принимающего: объяснение применимо и до появления этого блока.
    element: null,
    title: 'Статус заявки',
    description:
      'После принятия в работу, отказа, завершения или отзыва в карточке появляется отдельный блок «Статус заявки»: результат, время и комментарий. Пока заявка на рассмотрении, этого блока ещё нет.',
    optional: true,
    side: 'left',
    reveal: { open: 'first-application' },
  },
  {
    id: 'detail-questions',
    route: '/personal-cabinet',
    element: '[data-testid="application-questions"]',
    title: 'Обсуждение заявки',
    description:
      'Блок «Обсуждение заявки» разворачивается по заголовку. Кнопка «Начать обсуждение» заводит новую тему, ответы собираются в тред под ней. Так уточняют детали, не звоня и не подавая заявку заново; непрочитанное помечается меткой «Новое».',
    optional: true,
    side: 'bottom',
    reveal: { open: 'first-application' },
  },
  {
    id: 'detail-actions-intro',
    route: '/personal-cabinet',
    element: '[data-testid="ob-detail-header"]',
    title: 'Что можно сделать с заявкой',
    description:
      'В шапке карточки собраны действия: дополнить, продублировать, скачать бланки, отозвать. Какие из них доступны, зависит от того, на какой стадии заявка. Разберём их по очереди.',
    optional: true,
    side: 'bottom',
    align: 'start',
    reveal: { open: 'first-application' },
  },
  {
    id: 'detail-supplement',
    route: '/personal-cabinet',
    element: '[data-testid="app-detail-button-supplement"]',
    title: 'Дополнить поданную заявку',
    description:
      'Кнопка «Дополнить» добавляет машины, сотрудников или позиции в уже поданную заявку - вторую подавать не нужно. Если заявка уже в работе, добавка уйдёт на отдельный круг согласования, а выданные пропуска продолжат действовать.',
    optional: true,
    requires: 'action.supplement.application',
    side: 'bottom',
    reveal: { open: 'application-actions' },
  },
  {
    id: 'detail-duplicate',
    route: '/personal-cabinet',
    requires: 'page.new_application',
    element: '[data-testid="ob-detail-duplicate"]',
    title: 'Продублировать / продлить',
    description:
      'Кнопка «Продублировать / продлить» создаёт новую заявку с прежним составом. Выберите срок для копии: «На следующий месяц», «На завтра» или «Другой срок». Срок исходной заявки не изменится.',
    optional: true,
    side: 'bottom',
    reveal: { open: 'application-actions' },
  },
  {
    id: 'detail-revoke',
    route: '/personal-cabinet',
    element: '[data-testid="ob-detail-revoke"]',
    title: 'Отозвать свою заявку',
    description:
      'Передумали или ошиблись - кнопка «Отозвать» снимает заявку с рассмотрения, система переспросит перед этим. Отозвать можно только свою заявку и только пока она не закрыта.',
    optional: true,
    side: 'bottom',
    reveal: { open: 'application-actions' },
  },
];
