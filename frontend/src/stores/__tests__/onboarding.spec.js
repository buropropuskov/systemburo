import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { useOnboardingStore } from '../onboarding';
import { useAuthStore } from '../auth';
import { usePermissionsStore } from '../permissions';
import { usePDConsentStore } from '../pdConsent';
import { onboardingSteps, ONBOARDING_VERSION } from '@/components/onboarding/onboardingSteps';
import {
  securityOnboardingSteps,
  SECURITY_ONBOARDING_VERSION,
} from '@/components/onboarding/securityOnboardingSteps';
import { getOnboardingStatus, markOnboardingComplete, getSecurityPostContext } from '@/api/onboarding';
import { getMyApprovalRole } from '@/api/approvers';
import { getUserApplicationsPaginated } from '@/api/applications';
import { syncDemoBackend } from '@/components/onboarding/demoBackend';
import { createAutostart } from '@/components/onboarding/tourAutostart';
import { saveProgress } from '@/components/onboarding/tourProgress';
import { getMe } from '@/api/auth';
vi.mock('@/api/auth', async original => ({ ...await original(), getMe: vi.fn() }));

vi.mock('@/api/onboarding', () => ({
  getOnboardingStatus: vi.fn(),
  markOnboardingComplete: vi.fn(),
  getSecurityPostContext: vi.fn(),
}));

vi.mock('@/api/approvers', () => ({
  getMyApprovalRole: vi.fn(),
}));

vi.mock('@/api/applications', () => ({ getAccessibleAttachments: vi.fn(async () => ({ items: [{ id: 1 }], meta: { total: 1 } })),
  getUserApplicationsPaginated: vi.fn(),
}));

vi.mock('@/components/onboarding/demoBackend', () => ({
  syncDemoBackend: vi.fn(),
}));

/**
 * Девять шагов про карточку заявки живут под `needs: 'hasOwnApplication'`, и по
 * умолчанию (заявок нет) их в наборе не будет. Тестам, которые ждут ПОЛНЫЙ тур,
 * нужно сперва «завести» человеку заявку - как это делает gatingData на старте.
 */
async function withOwnApplication(store) {
  if (!useAuthStore().userId) enterWithFixture(createMockJWT({ username: 'fixture', user_id: 101 }));
  store.ownApplicationLoaded = false;
  getUserApplicationsPaginated.mockResolvedValue({ items: [{ id: 1 }], meta: { total: 1 } });
  await store.ensureOwnApplication();
}

// Эти сценарии начинаются с уже загруженными правами учебного пользователя.
// Применяем заданные тестом данные после первого входа, когда очищен гостевой контекст.
function enterWithFixture(token) {
  const auth = useAuthStore();
  const permissions = usePermissionsStore();
  const { mode, effective, loaded } = permissions;
  const type = auth.userTypeCode;
  const initial = !auth.token;
  auth.setTokens(token);
  if (initial) {
    Object.assign(permissions, { mode, effective, loaded });
    auth.userTypeCode = type;
  }
}

function createMockJWT(payload, expiresInSeconds = 3600) {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = btoa(JSON.stringify({
    ...payload,
    exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
  }));
  return `${header}.${body}.fake-signature`;
}

/** Выдать перечисленные права текущему пользователю (режим normal). */
function grant(...keys) {
  const permissions = usePermissionsStore();
  permissions.mode = 'normal';
  permissions.effective = Object.fromEntries(keys.map((k) => [k, { value: 'allow', source: 'base' }]));
  permissions.loaded = true;
  // Legacy scenarios begin with known populated data; launch readiness has its own suite.
  useOnboardingStore().accessibleContext = { hasItems: true };
  useOnboardingStore().accessibleContextLoaded = true;
}

// requires берём из конфигурации, а полный fixture явно включает входы в разделы
// и чтение/запись реестров. Специальные запреты проверяются отдельно, без super.
const USER_REQUIRES_STEPS = onboardingSteps.filter((s) => s.requires);
const USER_PAGE_RIGHTS = ['page.cars', 'page.employees', 'page.new_application',
  'entity.cars.read', 'entity.cars.write', 'entity.employees.read', 'entity.employees.write'];
const USER_TOUR_RIGHTS = [...new Set([...USER_REQUIRES_STEPS.map((s) => s.requires), ...USER_PAGE_RIGHTS])];

describe('onboarding store', () => {
  beforeEach(() => {
    // Позиция тура живёт в localStorage и протекала между тестами: запись одного
    // ломала соседа, который проверяет, что после финала её нет.
    localStorage.clear();
    setActivePinia(createPinia());
    // These legacy scenarios start after access has loaded. Unknown access is
    // covered separately rather than treated as a valid empty permissions set.
    usePermissionsStore().loaded = true;
    useAuthStore().userTypeCode = 'user';
    const store = useOnboardingStore();
    store.ownApplicationLoaded = true;
    store.factRouteLoaded = true;
    store.accessibleContextLoaded = true;
    store.accessibleContext = { hasItems: true };
    getOnboardingStatus.mockReset();
    markOnboardingComplete.mockReset();
    markOnboardingComplete.mockResolvedValue({ message: 'ok' });
    getSecurityPostContext.mockReset();
    getSecurityPostContext.mockResolvedValue(null);
    getMyApprovalRole.mockReset();
    getMyApprovalRole.mockResolvedValue({ is_approver: false, is_reviewer: false });
    getMe.mockResolvedValue({ user_type_code: 'user' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('start / stop', () => {
    it('start() активирует тур, ставит его ключ и сбрасывает индекс на 0', () => {
      const store = useOnboardingStore();
      store.setIndex(3);
      expect(store.start({ tour: 'user' })).toBe(true);

      expect(store.isActive).toBe(true);
      expect(store.activeTourKey).toBe('user');
      expect(store.currentIndex).toBe(0);
    });

    it('start() идемпотентен при уже активном туре', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      store.setIndex(2);
      expect(store.start({ tour: 'guard' })).toBe(false);

      expect(store.isActive).toBe(true);
      expect(store.activeTourKey).toBe('user');
      expect(store.currentIndex).toBe(2);
    });

    it('start() незнакомого тура не активирует ничего', () => {
      const store = useOnboardingStore();
      expect(store.start({ tour: 'nope' })).toBe(false);
      expect(store.isActive).toBe(false);
      expect(store.activeTourKey).toBe(null);
    });

    // Все пять туров реестра написаны, поэтому «ненаписанный» проверяем ключом,
    // которого в реестре нет: механика та же (нечего показывать - не стартуем),
    // а тест не умрёт от наполнения очередной заготовки.
    it('start() тура, которого нет в реестре, не активирует ничего', () => {
      const store = useOnboardingStore();
      expect(store.start({ tour: 'no-such-tour' })).toBe(false);
      expect(store.isActive).toBe(false);
    });

    it('start({ manual: true }) выставляет isManual', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user', manual: true });
      expect(store.isManual).toBe(true);
    });

    it('start() без manual оставляет isManual false', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      expect(store.isManual).toBe(false);
    });

    it('stop() деактивирует тур', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      store.stop();
      expect(store.isActive).toBe(false);
    });
  });

  describe('setIndex / reset', () => {
    it('setIndex меняет currentIndex', () => {
      grant('header.report_problem', 'page.new_application');
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      store.setIndex(2);
      expect(store.currentIndex).toBe(2);
      expect(store.currentStep).toBe(onboardingSteps[2]);
    });

    it('reset сбрасывает активность, индекс, ключ тура и per-user статус', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      store.setIndex(2);
      store.markCompleted();
      store.reset();

      expect(store.isActive).toBe(false);
      expect(store.currentIndex).toBe(0);
      expect(store.activeTourKey).toBe(null);
      expect(store.completedByTour).toEqual({});
      expect(store.statusLoaded).toBe(false);
    });

    it('reset чистит кэш роли согласования - следующий юзер тянет свою', async () => {
      getMyApprovalRole.mockResolvedValue({ is_approver: true, is_reviewer: false });
      const store = useOnboardingStore();
      await store.ensureApprovalRole();
      expect(store.approvalRole.isApprover).toBe(true);

      store.reset();
      expect(store.approvalRole).toEqual({ isApprover: false, isReviewer: false });
      expect(store.approvalRoleLoaded).toBe(false);

      await store.ensureApprovalRole();
      expect(getMyApprovalRole).toHaveBeenCalledTimes(2);
    });
  });

  describe('steps активного тура', () => {
    it('без активного тура набор шагов пуст', () => {
      const store = useOnboardingStore();
      expect(store.steps).toEqual([]);
      expect(store.totalSteps).toBe(0);
      expect(store.currentStep).toBe(null);
    });

    it('тур заявителя отдаёт свои шаги (при наличии прав на permission-шаги)', async () => {
      grant(...USER_TOUR_RIGHTS);
      const store = useOnboardingStore();
      await withOwnApplication(store);
      store.start({ tour: 'user' });
      expect(store.steps).toEqual(onboardingSteps);
      expect(store.totalSteps).toBe(onboardingSteps.length);
    });

    it('тур охраны отдаёт свои шаги плюс финал празднования', () => {
      grant('header.report_problem', 'page.available');
      const store = useOnboardingStore();
      store.start({ tour: 'guard' });
      const available = securityOnboardingSteps.filter(step => !['sec-nav-tables', 'sec-nav-tables-open'].includes(step.id));
      expect(store.steps.slice(0, available.length)).toEqual(available);
      expect(store.steps[store.steps.length - 1].id).toBe('sec-finish');
      expect(store.currentStep).toBe(securityOnboardingSteps[0]);
    });

    it('набор шагов не зависит от типа пользователя - только от выбранного тура', async () => {
      grant(...USER_TOUR_RIGHTS);
      const auth = useAuthStore();
      auth.userTypeCode = 'security';
      const store = useOnboardingStore();
      await withOwnApplication(store);
      store.start({ tour: 'user' });
      expect(store.steps).toEqual(onboardingSteps);
    });
  });

  /**
   * Тур одинаков для всех: у человека без своих заявок шаги про карточку никуда
   * не деваются, а данные для них на время тура подставляются примерные (см.
   * demoBackend.js). Знать заранее, есть ли заявка, всё равно нужно - от этого
   * зависит, включать ли подмену.
   */
  /**
   * Примерная заявка нужна ровно тем, у кого своей нет: остальным подмена стёрла
   * бы настоящий список кабинета. И живёт она ровно столько, сколько тур.
   */
  describe('примерные данные включаются по надобности', () => {
    beforeEach(() => {
      syncDemoBackend.mockClear();
      const store = useOnboardingStore(); store.ownApplicationLoaded = false;
      store.approvalRoleLoaded = true; store.approvalRole = { isApprover: true, isReviewer: false };
      grant('page.center'); enterWithFixture(createMockJWT({ username: 'fixture', user_id: 101 }));
    });

    it('без своей заявки тур поднимает пример', async () => {
      getUserApplicationsPaginated.mockResolvedValue({ items: [], meta: { total: 0 } });
      const store = useOnboardingStore();
      await store.ensureOwnApplication();
      store.start({ tour: 'user' });

      expect(syncDemoBackend).toHaveBeenCalledWith(true, false, 'user');
    });

    it('со своей заявкой пример не поднимается - список остаётся настоящим', async () => {
      const store = useOnboardingStore();
      await withOwnApplication(store);
      store.start({ tour: 'user' });

      expect(syncDemoBackend).toHaveBeenCalledWith(true, true, 'user');
    });

    it('тур принимающего поднимает пример даже со своими заявками', async () => {
      // Обучение про чужие заявки идёт в Центре: там у каждого своё, и без
      // примера состав тура зависит от того, что лежит в списке сегодня (#2580).
      const store = useOnboardingStore();
      await withOwnApplication(store);
      grant('page.center');
      getMyApprovalRole.mockResolvedValue({ is_approver: true, is_reviewer: false });
      await store.prepareTour('accept');
      store.start({ tour: 'accept' });

      expect(syncDemoBackend).toHaveBeenCalledWith(true, false, 'accept', {
        snapshot: expect.objectContaining({ scene: 'accept-ready', actorId: useAuthStore().userId }),
      });
    });

    it('досмотренный тур запускается сначала, даже если позиция залежалась', () => {
      // Запись от прошлой версии кода переживает обновление: у того, кто проходил
      // тур раньше, она указывала на последний шаг, и обучение открывалось сразу
      // на «Готово» (#2603).
      localStorage.setItem(
        'ob:progress:1:accept',
        JSON.stringify({ index: 20, at: Date.now(), onScreen: false, version: 3 }),
      );
      const store = useOnboardingStore();
      store.markCompleted(true);
      store.stop(true);
      store.start({ tour: 'accept' });

      expect(store.currentIndex).toBe(0);
    });

    it('после финала позиция не остаётся - stop не возвращает её', async () => {
      // markCompleted чистит запись, но stop идёт последним и сохранял её заново:
      // следующий запуск уводил на страницу последнего шага без единого шага на
      // экране (#2600).
      const store = useOnboardingStore();
      store.start({ tour: 'accept' });
      store.setIndex(8);
      store.markCompleted(true);
      store.stop(true);

      expect(localStorage.getItem('ob:progress:1:accept')).toBe(null);
    });

    it('конец тура снимает подмену', async () => {
      getUserApplicationsPaginated.mockResolvedValue({ items: [], meta: { total: 0 } });
      const store = useOnboardingStore();
      await store.ensureOwnApplication();
      store.start({ tour: 'user' });
      store.stop();

      expect(syncDemoBackend).toHaveBeenLastCalledWith(false);
    });

    it('смена пользователя тоже снимает подмену', () => {
      const store = useOnboardingStore();
      store.reset();
      expect(syncDemoBackend).toHaveBeenLastCalledWith(false);
    });
  });

  /**
   * Тур длинный, и перерыв в нём - нормальная часть жизни: человека отвлекли,
   * он обновил страницу, ушёл домой. Позиция должна пережить всё это.
   */
  describe('продолжение с сохранённого места', () => {
    beforeEach(() => localStorage.clear());

    it('следующий запуск поднимает тур с той же главы', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      store.setIndex(18);
      store.stop();

      const again = useOnboardingStore();
      again.start({ tour: 'user' });
      expect(again.currentIndex).toBe(18);
      expect(again.resumedFrom).toBe(18);
    });

    it('«пройти сначала» начинает с первого шага', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      store.setIndex(18);
      store.stop();

      store.start({ tour: 'user', restart: true });
      expect(store.currentIndex).toBe(0);
      expect(store.resumedFrom).toBe(0);
    });

    it('меню знает, что есть с чего продолжить', () => {
      const store = useOnboardingStore();
      expect(store.hasProgress('user')).toBe(false);
      store.start({ tour: 'user' });
      store.setIndex(5);
      expect(store.hasProgress('user')).toBe(true);
    });

    it('досмотренный до конца тур продолжать нечего', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      store.setIndex(30);
      store.markCompleted(true);
      expect(store.hasProgress('user')).toBe(false);
    });

    it('позиция дальше последнего шага не уводит тур в пустоту', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      const beyond = store.totalSteps + 50;
      store.setIndex(beyond);
      store.stop();

      store.start({ tour: 'user' });
      expect(store.currentIndex).toBeLessThan(store.totalSteps);
    });
  });

  describe('состав тура не зависит от данных', () => {
    beforeEach(() => {
      useOnboardingStore().ownApplicationLoaded = false;
      enterWithFixture(createMockJWT({ username: 'fixture', user_id: 101 }));
    });
    it('без своей заявки шаги про её карточку остаются', async () => {
      grant(...USER_TOUR_RIGHTS);
      getUserApplicationsPaginated.mockResolvedValue({ items: [], meta: { total: 0 } });
      const store = useOnboardingStore();
      await store.ensureOwnApplication();
      store.start({ tour: 'user' });

      const ids = store.steps.map((s) => s.id);
      expect(ids).toContain('cabinet-application-row');
      expect(ids).toContain('detail-status');
      expect(ids).toContain('detail-revoke');
      expect(store.totalSteps).toBe(onboardingSteps.length);
    });

    it('с заявкой набор такой же', async () => {
      grant(...USER_TOUR_RIGHTS);
      const store = useOnboardingStore();
      await withOwnApplication(store);
      store.start({ tour: 'user' });

      expect(store.totalSteps).toBe(onboardingSteps.length);
      expect(store.steps.map((s) => s.id)).toContain('detail-revoke');
    });

    it('число шагов не меняется по ходу тура - состав известен на старте', async () => {
      grant(...USER_TOUR_RIGHTS);
      getUserApplicationsPaginated.mockResolvedValue({ items: [], meta: { total: 0 } });
      const store = useOnboardingStore();
      await store.ensureOwnApplication();
      store.start({ tour: 'user' });

      const before = store.totalSteps;
      store.setIndex(5);
      store.setIndex(20);
      expect(store.totalSteps).toBe(before);
    });

    it('ошибка запроса не включает пример и не позволяет начать неподготовленный тур', async () => {
      grant(...USER_TOUR_RIGHTS);
      getUserApplicationsPaginated.mockRejectedValue(new Error('сеть'));
      const store = useOnboardingStore();
      await store.ensureOwnApplication();
      expect(store.start({ tour: 'user' })).toBe(false);

      expect(store.hasOwnApplication).toBe(false);
      expect(store.ownApplicationLoaded).toBe(false);
      expect(syncDemoBackend).not.toHaveBeenCalledWith(true, false, 'user');
    });

    it('запрос уходит один раз за сессию, сбрасывается вместе с пользователем', async () => {
      getUserApplicationsPaginated.mockClear();
      const store = useOnboardingStore();
      await withOwnApplication(store);
      await store.ensureOwnApplication();
      expect(getUserApplicationsPaginated).toHaveBeenCalledTimes(1);

      store.reset();
      expect(store.hasOwnApplication).toBe(false);
      await store.ensureOwnApplication();
      expect(getUserApplicationsPaginated).toHaveBeenCalledTimes(2);
    });
  });

  describe('requires - шаг без права выброшен из набора', () => {
    // These cases isolate leaf/action permissions. Entry-point denials are tested
    // separately in onboardingApplicability.spec; keep their pages available here.
    beforeEach(() => grant(...USER_PAGE_RIGHTS));
    const deniedSteps = USER_REQUIRES_STEPS.filter((step) => !USER_PAGE_RIGHTS.includes(step.requires));
    it('без header.report_problem шага «Сообщить о проблеме» в туре нет', async () => {
      grant(...USER_TOUR_RIGHTS.filter((k) => k !== 'header.report_problem'));
      const store = useOnboardingStore();
      await withOwnApplication(store);
      store.start({ tour: 'user' });

      const dropped = USER_REQUIRES_STEPS.filter((s) => s.requires === 'header.report_problem').length;
      expect(store.steps.some((s) => s.id === 'header-feedback')).toBe(false);
      expect(store.steps.some((s) => s.id === 'header-submit')).toBe(true);
      expect(store.totalSteps).toBe(onboardingSteps.length - dropped);
    });

    it('без прав на отдельные действия выброшены связанные с ними шаги', async () => {
      const store = useOnboardingStore();
      await withOwnApplication(store);
      store.start({ tour: 'user' });

      expect(deniedSteps.length).toBeGreaterThan(0);
      expect(store.steps.some((s) => deniedSteps.includes(s))).toBe(false);
      expect(store.totalSteps).toBe(onboardingSteps.length - deniedSteps.length);
    });

    it('выброшенный шаг не сдвигает индексацию оставшихся (нет дырки в счётчике)', async () => {
      const store = useOnboardingStore();
      await withOwnApplication(store);
      store.start({ tour: 'user' });
      // Права разделов сохранены, поэтому пропускаются только шаги отдельных действий.
      expect(store.steps.map((s) => s.id))
        .toEqual(onboardingSteps.filter((s) => !deniedSteps.includes(s)).map((s) => s.id));
      expect(store.steps.map((s) => s.id)).not.toContain('header-feedback');
      expect(store.steps.map((s) => s.id)).toContain('header-submit');
    });

    // Счётчик поповера считает по той же store.steps (useOnboarding.buildProgressBlock:
    // steps без optional), поэтому выброшенный шаг не оставляет дырки в нумерации.
    it('выброшенный шаг не считается в «шаг N из M»', () => {
      const withRights = (() => {
        grant(...USER_TOUR_RIGHTS);
        const s = useOnboardingStore();
        s.start({ tour: 'user' });
        return s.steps.filter((x) => !x.optional).length;
      })();

      setActivePinia(createPinia());
      grant(...USER_PAGE_RIGHTS);
      const store = useOnboardingStore();
      store.ownApplicationLoaded = true;
      store.start({ tour: 'user' });
      const withoutRights = store.steps.filter((s) => !s.optional).length;

      // optional-шаги в счётчик не входят изначально, поэтому разницу дают только
      // обязательные из числа гейтящихся.
      const countedDrop = deniedSteps.filter((s) => !s.optional).length;
      expect(withoutRights).toBe(withRights - countedDrop);
    });

    it('без action.supplement.application шага «Дополнить» в туре нет (#1740)', async () => {
      grant(...USER_TOUR_RIGHTS.filter((k) => k !== 'action.supplement.application'));
      const store = useOnboardingStore();
      await withOwnApplication(store);
      store.start({ tour: 'user' });

      expect(store.steps.some((s) => s.id === 'detail-supplement')).toBe(false);
      // Соседи по карточке правами не закрыты и остаются - выброшен ровно один шаг.
      expect(store.steps.some((s) => s.id === 'detail-duplicate')).toBe(true);
      expect(store.steps.some((s) => s.id === 'detail-revoke')).toBe(true);
    });

    it('с правом шаг «Дополнить» возвращается на своё место в карточке (#1740)', async () => {
      grant(...USER_TOUR_RIGHTS);
      const store = useOnboardingStore();
      await withOwnApplication(store);
      store.start({ tour: 'user' });

      const ids = store.steps.map((s) => s.id);
      expect(ids.indexOf('detail-questions')).toBeLessThan(ids.indexOf('detail-supplement'));
      expect(ids.indexOf('detail-supplement')).toBeLessThan(ids.indexOf('detail-revoke'));
    });

    it('режим super пропускает все requires-шаги', async () => {
      const permissions = usePermissionsStore();
      permissions.mode = 'super';
      const store = useOnboardingStore();
      await withOwnApplication(store);
      store.start({ tour: 'user' });
      expect(store.totalSteps).toBe(onboardingSteps.length);
    });

    it('в туре охраны тот же шаг гейтится тем же правом', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'guard' });
      expect(store.steps.some((s) => s.id === 'sec-header-feedback')).toBe(false);
    });
  });

  describe('гейтинг туров (availableTours)', () => {
    const keys = (store) => store.availableTours.map((t) => t.key);

    it('обычный аутентифицированный пользователь видит только тур заявителя', () => {
      enterWithFixture(createMockJWT({ username: 'ivanov' }));
      const store = useOnboardingStore();
      expect(keys(store)).toEqual(['user']);
    });

    it('неаутентифицированный не видит ни одного тура', () => {
      const store = useOnboardingStore();
      expect(keys(store)).toEqual([]);
    });

    it('охранник по типу пользователя видит тур охраны', async () => {
      const auth = useAuthStore();
      enterWithFixture(createMockJWT({ username: 'guard1' }));
      auth.userTypeCode = 'security';
      getMe.mockResolvedValue({ user_type_code: 'security' });
      const store = useOnboardingStore();
      await store.ensureSelectionContext();
      expect(keys(store)).toEqual(['user', 'guard']);
    });

    it('тур охраны доступен и по праву page.available без типа security', () => {
      enterWithFixture(createMockJWT({ username: 'ivanov' }));
      grant('page.available');
      const store = useOnboardingStore();
      expect(keys(store)).toContain('guard');
    });

    it('тур охраны доступен по праву page.available', () => {
      enterWithFixture(createMockJWT({ username: 'ivanov' }));
      grant('page.available');
      const store = useOnboardingStore();
      expect(keys(store)).toContain('guard');
    });

    // Одного page.tables мало: большая часть тура живёт на «Доступных мне», куда
    // это право не пускает, и тур обрывался бы на первом шаге сегмента.
    it('тур охраны не появляется по одному праву page.tables', () => {
      enterWithFixture(createMockJWT({ username: 'ivanov' }));
      grant('page.tables');
      const store = useOnboardingStore();
      expect(keys(store)).not.toContain('guard');
    });

    it('согласующий (isReviewer) получает тур approve', async () => {
      getMyApprovalRole.mockResolvedValue({ is_approver: false, is_reviewer: true });
      grant('page.center'); // чужие заявки согласуют только из центра
      enterWithFixture(createMockJWT({ username: 'ivanov' }));
      const store = useOnboardingStore();
      await store.ensureApprovalRole();

      expect(store.tourContext.approvalRole).toEqual({ isApprover: false, isReviewer: true });
      // Тур принимающего согласующему не положен: тот голосует, а не берёт в работу.
      expect(keys(store)).toEqual(['user', 'approve']);
    });

    it('принимающий (isApprover) прошёл бы гейт accept', async () => {
      getMyApprovalRole.mockResolvedValue({ is_approver: true, is_reviewer: false });
      enterWithFixture(createMockJWT({ username: 'ivanov' }));
      const store = useOnboardingStore();
      await store.ensureApprovalRole();
      expect(store.tourContext.approvalRole).toEqual({ isApprover: true, isReviewer: false });
    });

    it('супер-админ-охранник видит всё, кроме тура принимающего', () => {
      const permissions = usePermissionsStore();
      permissions.mode = 'super';
      const auth = useAuthStore();
      enterWithFixture(createMockJWT({ username: 'root', is_super_admin: true }));
      auth.userTypeCode = 'security';
      const store = useOnboardingStore();
      // Право approve супер-админу даёт режим super, а вот accept гейтится
      // членством в справочнике принимающих - его никакие права не заменяют.
      expect(keys(store)).toEqual(['user', 'guard', 'approve', 'admin']);
    });
  });

  describe('pickAutostartTour (приоритет автозапуска)', () => {
    function setupAdmin(mode) {
      enterWithFixture(createMockJWT({ username: 'fixture', user_id: 101, is_super_admin: mode === 'super' }));
      usePermissionsStore().mode = mode;
      getOnboardingStatus.mockResolvedValue({ completed: {}, finished: [] });
      return useOnboardingStore();
    }

    it.each(['admin', 'super'])('при первом входе %s видит Админку и сохраняет ручной доступ к охране', async (mode) => {
      const store = setupAdmin(mode);
      useAuthStore().userTypeCode = 'security'; // В кеше мог остаться тип предыдущего пользователя.
      await createAutostart(store, () => '/news')();
      expect(store.activeTourKey).toBe('admin');
      expect(store.isManual).toBe(false);
      expect(store.availableTours.map((t) => t.key)).toContain('guard');
      expect(getSecurityPostContext).not.toHaveBeenCalled();
    });

    it('у охранника с правами администратора сохраняется профильный автозапуск', async () => {
      const store = setupAdmin('admin');
      getMe.mockResolvedValueOnce({ user_type_code: 'security' });
      await createAutostart(store, () => '/news')();
      expect(store.activeTourKey).toBe('guard');
      expect(store.isManual).toBe(false);
    });

    it('при неизвестном типе не угадывает тур и повторяет запрос при следующем входе', async () => {
      const store = setupAdmin('super');
      const launch = createAutostart(store, () => '/news');
      getMe.mockRejectedValueOnce(new Error('network'));
      await launch();
      expect(store.isActive).toBe(false);
      expect(store.availableTours.map((t) => t.key)).toContain('guard');
      await launch();
      expect(store.activeTourKey).toBe('admin');
    });

    it('сначала продолжает прерванный тур охраны самого пользователя, даже при сбое загрузки типа', async () => {
      const store = setupAdmin('super');
      saveProgress(202, 'user', 3, true);
      saveProgress(101, 'guard', 1, true);
      getMe.mockRejectedValueOnce(new Error('network'));
      await createAutostart(store, () => '/news')();
      expect(store.activeTourKey).toBe('guard');
      expect(store.resumedFrom).toBe(1);
      expect(store.isManual).toBe(true);
    });

    async function reloadAdmin() {
      setActivePinia(createPinia());
      usePermissionsStore().loaded = true;
      const store = setupAdmin('admin');
      await createAutostart(store, () => '/news')();
      return store;
    }

    it.each([['admin', false], ['guard', false], ['guard', true]])(
      'старая запись %s при наличии истории %s', async (key, seen) => {
        if (seen) getOnboardingStatus.mockResolvedValueOnce({ completed: { admin: 1 }, finished: [] });
        saveProgress(101, key, 1, true);
        const storageKey = 'ob:progress:101:' + key;
        const saved = JSON.parse(localStorage.getItem(storageKey));
        delete saved.automatic;
        localStorage.setItem(storageKey, JSON.stringify(saved));
        const resumed = await reloadAdmin();
        expect(resumed.resumedFrom).toBe(1);
        expect(resumed.isManual).toBe(seen);
      },
    );

    it('после потери связи сохраняет выбор, повторяет запись и допускает последующий сброс', async () => {
      const first = await reloadAdmin();
      first.setIndex(1);
      markOnboardingComplete.mockRejectedValueOnce(new Error('offline'));
      first.markCompleted(false);
      first.stop();
      await Promise.resolve();
      expect(markOnboardingComplete).toHaveBeenCalledOnce();
      const next = await reloadAdmin();
      expect(next.isActive).toBe(false);
      expect(next.hasFinished('admin')).toBe(false);
      expect(markOnboardingComplete).toHaveBeenCalledTimes(2);
      expect(markOnboardingComplete.mock.calls[1]).toEqual(markOnboardingComplete.mock.calls[0]);
      expect(next.start({ tour: 'admin', manual: true })).toBe(true);
      expect(next.currentIndex).toBe(1);
      next.stop();
      // После подтверждения записи пустой статус снова означает сброс на сервере.
      expect((await reloadAdmin()).isActive).toBe(true);
      expect(markOnboardingComplete).toHaveBeenCalledTimes(2);
    });

    it('не передаёт чужую отметку и не повторяет уже принятую сервером запись', async () => {
      const first = await reloadAdmin();
      markOnboardingComplete.mockRejectedValueOnce(new Error('offline'));
      first.markCompleted(false);
      first.stop();
      await Promise.resolve();
      const version = first.completedByTour.admin;
      useAuthStore().setTokens(createMockJWT({ username: 'other', user_id: 202 }));
      await first.loadStatus();
      expect(first.hasSeenAnyTour()).toBe(false);
      getOnboardingStatus.mockResolvedValueOnce({ completed: { admin: version }, finished: ['admin'] });
      const confirmed = await reloadAdmin();
      expect(confirmed.hasFinished('admin')).toBe(true);
      expect(markOnboardingComplete).toHaveBeenCalledOnce();
      expect((await reloadAdmin()).isActive).toBe(true);
    });

    it.each([false, true])('после перезагрузки сохраняет способ запуска тура (ручной %s)', async (manual) => {
      const initial = setupAdmin('admin');
      const launch = store => createAutostart(store, () => '/news')();
      if (manual) {
        await initial.ensureSelectionContext();
        expect(initial.start({ tour: 'admin', manual: true })).toBe(true);
      } else {
        await launch(initial);
      }
      initial.setIndex(1);

      // Новое хранилище приложения, тот же браузер и тот же пользователь.
      setActivePinia(createPinia());
      usePermissionsStore().loaded = true;
      const resumed = setupAdmin('admin');
      await launch(resumed);
      expect(resumed.activeTourKey).toBe('admin');
      expect(resumed.resumedFrom).toBe(1);
      expect(resumed.isManual).toBe(manual);
      if (!resumed.isManual) resumed.markCompleted(false);
      resumed.stop();
      expect(resumed.hasFinished('admin')).toBe(false);
      if (!manual) {
        expect(markOnboardingComplete).toHaveBeenCalledOnce();
        await launch(resumed);
        expect(resumed.isActive).toBe(false);
      } else {
        expect(markOnboardingComplete).not.toHaveBeenCalled();
      }
      expect(resumed.start({ tour: 'admin', manual: true })).toBe(true);
      expect(resumed.currentIndex).toBe(1);
    });

    it('охрана приоритетнее заявителя', async () => {
      const auth = useAuthStore();
      enterWithFixture(createMockJWT({ username: 'guard1' }));
      auth.userTypeCode = 'security';
      getMe.mockResolvedValue({ user_type_code: 'security' });
      const store = useOnboardingStore();
      await store.ensureSelectionContext();
      expect(store.pickAutostartTour().key).toBe('guard');
    });

    // Замок на баг #1771: раньше автозапуск после пройденного тура находил
    // следующий непройденный, и человеку сыпало туры один за другим - завершил
    // охрану, вернулся на «Обзор», поехал тур пользователя, и так по всем.
    it('после любого показанного тура автозапуск молчит - остальные только вручную', () => {
      const auth = useAuthStore();
      enterWithFixture(createMockJWT({ username: 'guard1' }));
      auth.userTypeCode = 'security';
      const store = useOnboardingStore();
      store.completedByTour = { guard: SECURITY_ONBOARDING_VERSION };
      expect(store.pickAutostartTour()).toBeNull();
    });

    it('брошенный на середине тур автозапуск тоже гасит', () => {
      const auth = useAuthStore();
      enterWithFixture(createMockJWT({ username: 'guard1' }));
      auth.userTypeCode = 'security';
      const store = useOnboardingStore();
      // Версия записана, но до финала не дошли - finishedTours пуст.
      store.completedByTour = { guard: SECURITY_ONBOARDING_VERSION };
      store.finishedTours = [];
      expect(store.pickAutostartTour()).toBeNull();
    });

    it('все доступные туры пройдены - автозапускать нечего', () => {
      const auth = useAuthStore();
      enterWithFixture(createMockJWT({ username: 'guard1' }));
      auth.userTypeCode = 'security';
      const store = useOnboardingStore();
      store.completedByTour = {
        guard: SECURITY_ONBOARDING_VERSION,
        user: ONBOARDING_VERSION,
      };
      expect(store.pickAutostartTour()).toBe(null);
    });

    it('без доступных туров - null', () => {
      const store = useOnboardingStore();
      expect(store.pickAutostartTour()).toBe(null);
    });
  });

  // Автозапуск выбирает тур один раз, поэтому недогруженный гейтинг - это не
  // «покажем позже», а «покажем не тот тур».
  describe('ensureGatingContext (гейтинг дожидается прав и роли)', () => {
    it('дожидается неизвестного типа и прав, не загружая ненужную охране роль', async () => {
      const auth = useAuthStore();
      auth.userTypeCode = null;
      getMe.mockResolvedValue({ user_type_code: 'security' });
      const permissions = usePermissionsStore();
      permissions.loaded = false;
      permissions.fetchPermissions = vi.fn(async () => { permissions.loaded = true; });

      const store = useOnboardingStore();
      await store.ensureGatingContext();

      expect(permissions.fetchPermissions).toHaveBeenCalledOnce();
      expect(getMe).toHaveBeenCalledOnce();
      expect(auth.userTypeCode).toBe(null);
      expect(getMyApprovalRole).not.toHaveBeenCalled();
      expect(store.tourContext.isSecurity).toBe(true);
    });

    it('уже известный тип пользователя повторно не запрашивается', async () => {
      const auth = useAuthStore();
      auth.userTypeCode = 'organization';
      auth.loadUserTypeCode = vi.fn();
      usePermissionsStore().fetchPermissions = vi.fn();

      await useOnboardingStore().ensureGatingContext();
      expect(auth.loadUserTypeCode).not.toHaveBeenCalled();
    });

    it('после ожидания автозапуск видит тур, гейтящийся правом', async () => {
      const auth = useAuthStore();
      enterWithFixture(createMockJWT({ username: 'admin1' }));
      auth.loadUserTypeCode = vi.fn();
      const permissions = usePermissionsStore();
      permissions.loaded = false;
      // Права приезжают только внутри ensureGatingContext - до него их нет.
      permissions.fetchPermissions = vi.fn(async () => {
        permissions.mode = 'normal';
        permissions.loaded = true;
        permissions.effective = { 'page.available': { value: 'allow', source: 'base' } };
      });

      const store = useOnboardingStore();
      expect(store.pickAutostartTour().key).toBe('user');
      await store.ensureGatingContext();
      expect(store.pickAutostartTour().key).toBe('guard');
    });
  });

  describe('ensureApprovalRole (роль в согласовании)', () => {
    it('тянет роль один раз за сессию', async () => {
      getMyApprovalRole.mockResolvedValue({ is_approver: true, is_reviewer: true });
      const store = useOnboardingStore();
      await store.ensureApprovalRole();
      await store.ensureApprovalRole();

      expect(getMyApprovalRole).toHaveBeenCalledOnce();
      expect(store.approvalRole).toEqual({ isApprover: true, isReviewer: true });
    });

    it('конкурентные вызовы шлют один GET (in-flight guard)', async () => {
      let resolve;
      getMyApprovalRole.mockReturnValue(new Promise((r) => { resolve = r; }));
      const store = useOnboardingStore();
      const p1 = store.ensureApprovalRole();
      const p2 = store.ensureApprovalRole();
      resolve({ is_approver: true, is_reviewer: false });
      await Promise.all([p1, p2]);

      expect(getMyApprovalRole).toHaveBeenCalledOnce();
    });

    it('ошибка сети оставляет роль пустой и позволяет повтор', async () => {
      getMyApprovalRole.mockRejectedValue(new Error('network'));
      const store = useOnboardingStore();
      await store.ensureApprovalRole();

      expect(store.approvalRole).toEqual({ isApprover: false, isReviewer: false });
      expect(store.approvalRoleLoaded).toBe(false);
      await store.ensureApprovalRole();
      expect(getMyApprovalRole).toHaveBeenCalledTimes(2);
    });
  });

  describe('ensureFactRoute (сегмент фактовой таблицы охранника)', () => {
    beforeEach(() => { useOnboardingStore().factRouteLoaded = false; });
    it('резолвит route и добавляет сегмент отметки в хвост шагов тура охраны', async () => {
      getSecurityPostContext.mockResolvedValue({ route: '/table/kpp_1', tableType: 'cars', showFactTable: true });
      const permissions = usePermissionsStore();
      permissions.mode = 'super';
      const store = useOnboardingStore();
      const baseLen = securityOnboardingSteps.length;
      await store.ensureFactRoute();
      await store.prepareTour('guard');
      store.start({ tour: 'guard' });

      expect(store.factTableRoute).toBe('/table/kpp_1');
      expect(store.totalSteps).toBe(baseLen + 10);
      const tail = store.steps.slice(baseLen);
      expect(tail.map((s) => s.id)).toEqual([
        'sec-table-instruction',
        'sec-pass-intro',
        'sec-pass-row',
        'sec-pass-entry',
        'sec-pass-exit',
        'sec-on-territory',
        'sec-fact-intro',
        'sec-fact-report',
        'sec-fact-report-window',
        'sec-finish',
      ]);
      // шаги фактовой таблицы - на её route, а финал всегда на «Обзоре»: он
      // достижим любому вошедшему, и там же кнопка «Обучение» для повторного прохода
      expect(tail.slice(0, -1).every((s) => s.route === '/table/kpp_1')).toBe(true);
      const finalStep = tail[tail.length - 1];
      expect(finalStep.id).toBe('sec-finish');
      expect(finalStep.route).toBe('/news');
    });

    it('без доступного поста остаются обязательный материал «По факту» и финал', async () => {
      getSecurityPostContext.mockResolvedValue(null);
      const permissions = usePermissionsStore();
      permissions.mode = 'super';
      const store = useOnboardingStore();
      await store.ensureFactRoute();
      await store.prepareTour('guard');
      store.start({ tour: 'guard' });

      expect(store.factTableRoute).toBe(null);
      expect(store.totalSteps).toBe(securityOnboardingSteps.filter(step => !['sec-nav-tables', 'sec-nav-tables-open'].includes(step.id)).length + 2);
      const fact = store.steps.filter(step => step.id === 'sec-fact-intro');
      expect(fact).toHaveLength(1);
      expect(fact[0]).toMatchObject({ route: '/news', element: null });
      expect(fact[0].optional).not.toBe(true);
      const last = store.steps[store.steps.length - 1];
      expect(last.id).toBe('sec-finish');
      expect(last.route).toBe('/news');
    });

    it('идемпотентен - резолвит один раз за сессию', async () => {
      getSecurityPostContext.mockResolvedValue({ route: '/table/kpp_1', tableType: 'cars', showFactTable: true });
      const store = useOnboardingStore();
      await store.ensureFactRoute();
      await store.ensureFactRoute();

      expect(getSecurityPostContext).toHaveBeenCalledOnce();
    });

    it('start охраны не запускает фоновые запросы: подготовка обязательна до старта', async () => {
      getSecurityPostContext.mockResolvedValue({ route: '/table/kpp_1', tableType: 'cars', showFactTable: true });
      const store = useOnboardingStore();
      expect(store.start({ tour: 'guard' })).toBe(false);

      // Резолвер закрепляет shared in-flight до запуска запроса в microtask.
      await Promise.resolve();
      expect(getSecurityPostContext).not.toHaveBeenCalled();
      grant('page.available');
      expect((await store.prepareTour('guard')).status).toBe('ready');
      expect(store.start({ tour: 'guard' })).toBe(true);
      expect(store.factTableRoute).toBe('/table/kpp_1');
    });

    it('start тура заявителя резолв не запускает', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      expect(getSecurityPostContext).not.toHaveBeenCalled();
    });

    it('reset очищает route и позволяет резолву повториться для следующего юзера', async () => {
      getSecurityPostContext.mockResolvedValue({ route: '/table/kpp_1', tableType: 'cars', showFactTable: true });
      const store = useOnboardingStore();
      await store.ensureFactRoute();
      store.reset();

      expect(store.factTableRoute).toBe(null);
      await store.ensureFactRoute();
      expect(getSecurityPostContext).toHaveBeenCalledTimes(2);
    });
  });

  describe('loadStatus / hasCompleted (per-user, per-tour через API)', () => {
    beforeEach(() => {
      grant('page.center', 'page.available'); const store = useOnboardingStore();
      store.approvalRoleLoaded = true; store.approvalRole = { isApprover: true, isReviewer: false };
    });
    it('loadStatus тянет карту пройденных версий', async () => {
      getOnboardingStatus.mockResolvedValue({
        completed: { user: ONBOARDING_VERSION, guard: null, approve: null, accept: null, admin: null },
      });
      const store = useOnboardingStore();
      await store.loadStatus();

      expect(getOnboardingStatus).toHaveBeenCalledOnce();
      expect(store.completedByTour.user).toBe(ONBOARDING_VERSION);
      expect(store.statusLoaded).toBe(true);
      expect(store.hasCompleted('user')).toBe(true);
      expect(store.hasCompleted('guard')).toBe(false);
    });

    it('конкурентные loadStatus шлют один GET (guard от гонки)', async () => {
      let resolve;
      getOnboardingStatus.mockReturnValue(new Promise((r) => { resolve = r; }));
      const store = useOnboardingStore();
      const p1 = store.loadStatus();
      const p2 = store.loadStatus();
      resolve({ completed: {} });
      await Promise.all([p1, p2]);

      expect(getOnboardingStatus).toHaveBeenCalledOnce();
    });

    it('loadStatus при ошибке сети оставляет statusLoaded=false (fail-safe)', async () => {
      getOnboardingStatus.mockRejectedValue(new Error('network'));
      const store = useOnboardingStore();
      await store.loadStatus();

      expect(store.statusLoaded).toBe(false);
      expect(store.hasCompleted('user')).toBe(false);
    });

    it('hasCompleted сверяется с версией КОНКРЕТНОГО тура', async () => {
      getOnboardingStatus.mockResolvedValue({
        completed: { user: ONBOARDING_VERSION, guard: SECURITY_ONBOARDING_VERSION - 1 },
      });
      const store = useOnboardingStore();
      await store.loadStatus();

      expect(store.hasCompleted('user')).toBe(true);
      expect(store.hasCompleted('guard')).toBe(false);
    });

    it('подъём версии одного тура не сбрасывает остальные', async () => {
      getOnboardingStatus.mockResolvedValue({
        completed: { user: ONBOARDING_VERSION, guard: SECURITY_ONBOARDING_VERSION },
      });
      const store = useOnboardingStore();
      await store.loadStatus();
      // Имитируем подъём версии тура охраны: пройденная версия отстала на 1.
      store.completedByTour = { ...store.completedByTour, guard: SECURITY_ONBOARDING_VERSION - 1 };

      expect(store.hasCompleted('guard')).toBe(false);
      expect(store.isOutdated('guard')).toBe(true);
      expect(store.hasCompleted('user')).toBe(true);
      expect(store.isOutdated('user')).toBe(false);
    });

    it('isOutdated false у непройденного тура (он не «обновлён», а новый)', () => {
      const store = useOnboardingStore();
      expect(store.isOutdated('user')).toBe(false);
      expect(store.hasCompleted('user')).toBe(false);
    });

    it('hasCompleted/isOutdated незнакомого тура - false', () => {
      const store = useOnboardingStore();
      expect(store.hasCompleted('nope')).toBe(false);
      expect(store.isOutdated('nope')).toBe(false);
    });

    it('markCompleted пишет версию АКТИВНОГО тура локально и на бэкенд', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'guard' });
      store.markCompleted();

      expect(store.completedByTour.guard).toBe(SECURITY_ONBOARDING_VERSION);
      expect(store.hasCompleted('guard')).toBe(true);
      expect(store.hasCompleted('user')).toBe(false);
      expect(markOnboardingComplete).toHaveBeenCalledWith('guard', SECURITY_ONBOARDING_VERSION, false);
      // Закрыли на середине: запись есть (автозапуск гасим), «Пройден» нет.
      expect(store.hasFinished('guard')).toBe(false);
    });

    it('markCompleted(true) отмечает тур пройденным до конца', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'guard' });
      store.markCompleted(true);

      expect(store.hasFinished('guard')).toBe(true);
      expect(markOnboardingComplete).toHaveBeenCalledWith('guard', SECURITY_ONBOARDING_VERSION, true);
    });

    it('досмотр после пропуска доводит отметку до «Пройден»', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'guard' });
      store.markCompleted(false);
      store.stop();
      store.start({ tour: 'guard' });
      store.markCompleted(true);

      expect(store.hasFinished('guard')).toBe(true);
    });

    it('markCompleted без активного тура ничего не пишет', () => {
      const store = useOnboardingStore();
      store.markCompleted();
      expect(markOnboardingComplete).not.toHaveBeenCalled();
      expect(store.completedByTour).toEqual({});
    });

    it('markCompleted идемпотентен - повторный вызов не шлёт второй POST', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      store.markCompleted();
      store.markCompleted();
      expect(markOnboardingComplete).toHaveBeenCalledOnce();
    });

    it('markCompleted не падает при ошибке записи на бэкенд (fire-and-forget)', () => {
      markOnboardingComplete.mockRejectedValue(new Error('network'));
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      expect(() => store.markCompleted()).not.toThrow();
      expect(store.hasCompleted('user')).toBe(true);
    });
  });

  describe('revealOpen (сигнал раскрытия свёрнутого узла)', () => {
    it('setRevealOpen ставит и гасит цель', () => {
      const store = useOnboardingStore();
      expect(store.revealOpen).toBe(null);
      store.setRevealOpen('admin-column');
      expect(store.revealOpen).toBe('admin-column');
      store.setRevealOpen(null);
      expect(store.revealOpen).toBe(null);
    });

    it('reset гасит сигнал', () => {
      const store = useOnboardingStore();
      store.setRevealOpen('search-panel');
      store.reset();
      expect(store.revealOpen).toBe(null);
    });
  });

  describe('canShowTour', () => {
    it('false когда юзер не аутентифицирован', () => {
      const store = useOnboardingStore();
      expect(store.canShowTour).toBe(false);
    });

    it('true когда auth.isAuthenticated и зеркалит его значение', () => {
      const auth = useAuthStore();
      auth.setTokens(createMockJWT({ username: 'admin' }, 3600));

      const store = useOnboardingStore();
      expect(store.canShowTour).toBe(auth.isAuthenticated);
      expect(store.canShowTour).toBe(true);
    });

    it('false при истёкшем токене', () => {
      const auth = useAuthStore();
      auth.setTokens(createMockJWT({ username: 'admin' }, -100));

      const store = useOnboardingStore();
      expect(store.canShowTour).toBe(false);
    });

    // #1567: тур не должен подсвечивать интерфейс под неснимаемым окном согласия.
    it('false пока не дано согласие на обработку ПД, true после подтверждения', () => {
      const auth = useAuthStore();
      auth.setTokens(createMockJWT({ username: 'admin' }, 3600));
      const consent = usePDConsentStore();
      consent.resolved = true;
      consent.required = true;

      const store = useOnboardingStore();
      expect(store.canShowTour).toBe(false);

      consent.required = false;
      expect(store.canShowTour).toBe(true);
    });
  });

  describe('cross-page переходы', () => {
    it('advanceSegment сдвигает индекс на 1 и поднимает pendingSegment', () => {
      const store = useOnboardingStore();
      store.start({ tour: 'user' });
      store.setIndex(4);
      store.advanceSegment();
      expect(store.currentIndex).toBe(5);
      expect(store.pendingSegment).toBe(true);
    });

    it('clearPending сбрасывает флаг ожидания навигации', () => {
      const store = useOnboardingStore();
      store.advanceSegment();
      expect(store.pendingSegment).toBe(true);
      store.clearPending();
      expect(store.pendingSegment).toBe(false);
    });

    it('reset чистит pendingSegment вместе с состоянием', () => {
      const store = useOnboardingStore();
      store.advanceSegment();
      store.reset();
      expect(store.pendingSegment).toBe(false);
      expect(store.isActive).toBe(false);
      expect(store.currentIndex).toBe(0);
    });
  });
});
