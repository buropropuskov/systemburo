// Notification delivery is outside host navigation tests; keep router/API isolated.
import { installScrollIntoView } from './fixtureScrollIntoView';
let restoreScrollIntoView;
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }));
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { reactive } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';

/**
 * Уход со страницы во время тура.
 *
 * Тур ведёт по страницам сам и ждёт навигацию только тогда, когда сам её и
 * затеял. Если человек ушёл своим ходом - нажал пункт меню, ссылку или «Назад»
 * браузера, - шаги остаются от прежней страницы: поповер висит поверх чужого
 * экрана и подсвечивает то, чего здесь нет. Поймано руками на стенде: уход в
 * личный кабинет с четвёртого шага тура охранника оставлял шаг «Поиск по
 * системе» висеть поверх кабинета.
 */

const mocks = vi.hoisted(() => ({
  driver: { config: null, activeIndex: 0 },
  route: { path: '/news' },
  afterEachHandlers: [],
  router: {
    push: vi.fn(() => Promise.resolve()),
    afterEach: (fn) => { mocks.afterEachHandlers.push(fn); return () => {}; },
  },
}));

vi.mock('driver.js', () => ({
  driver: (config) => {
    mocks.driver.config = config;
    return {
      getConfig: () => mocks.driver.config,
      setConfig: (next) => { mocks.driver.config = next; },
      getActiveIndex: () => mocks.driver.activeIndex,
      getActiveElement: () => {
        const element = config.steps[mocks.driver.activeIndex]?.element;
        return typeof element === 'function' ? element() : element || null;
      },
      moveNext: () => {},
      movePrevious: () => {},
      moveTo: () => {},
      drive: (i) => { mocks.driver.activeIndex = i; },
      destroy: () => { config.onDestroyed?.(); },
    };
  },
}));

vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => mocks.router,
  createRouter: () => mocks.router,
  createWebHistory: () => ({}),
}));

vi.mock('@/composables/useOnboarding', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useOnboarding: () => ({
      ...actual.useOnboarding(),
      waitForElement: (selector) => Promise.resolve(document.querySelector(selector)),
    }),
  };
});

const steps = [
  { id: 'a', route: '/news', element: '[data-testid="ob-a"]', title: 'Первый', description: 'x' },
  { id: 'b', route: '/news', element: '[data-testid="ob-b"]', title: 'Второй', description: 'y' },
  { id: 'c', route: '/center', element: '[data-testid="ob-c"]', title: 'Третий', description: 'z' },
];

const store = reactive({
  steps,
  isActive: false,
  currentIndex: 0,
  isManual: true,
  pendingSegment: false,
  skippedIndexes: [],
  markSkipped(i) { if (!this.skippedIndexes.includes(i)) this.skippedIndexes.push(i); },
  statusLoaded: true,
  canShowTour: false,
  revealOpen: null,
  get currentStep() { return this.steps[this.currentIndex]; },
  setRevealOpen(v) { this.revealOpen = v || null; },
  demoAttachmentType: null,
  setDemoAttachment: vi.fn(function (value) { this.demoAttachmentType = value; }),
  setIndex(i) { this.currentIndex = i; },
  advanceSegment: vi.fn(),
  retreatSegment: vi.fn(),
  jumpToSegment: vi.fn(),
  clearPending: vi.fn(),
  markCompleted: vi.fn(),
  stop() { this.isActive = false; },
  ensureGatingContext: vi.fn().mockResolvedValue(),
  loadStatus: vi.fn().mockResolvedValue(),
  pickAutostartTour: () => null,
});

const ui = reactive({ tourForceExpand: false, sidebarHidden: false });
vi.mock('@/stores/onboarding', () => ({ useOnboardingStore: () => store }));
vi.mock('@/stores/ui', () => ({ useUiStore: () => ui }));

import OnboardingTour from '@/components/onboarding/OnboardingTour.vue';

let wrapper = null;

/** Сообщить хосту о состоявшейся навигации - тем же путём, что и роутер. */
async function navigateTo(path) {
  mocks.route.path = path;
  mocks.afterEachHandlers.forEach((fn) => fn({ path }));
  await flushPromises();
}

describe('OnboardingTour - уход со страницы во время тура', () => {
  beforeEach(async () => {
    restoreScrollIntoView = installScrollIntoView();
    mocks.driver.config = null;
    mocks.driver.activeIndex = 0;
    mocks.afterEachHandlers = [];
    mocks.route.path = '/news';
    store.isActive = false;
    store.currentIndex = 0;
    store.pendingSegment = false;
    store.skippedIndexes = [];
    store.isManual = true; store.markCompleted.mockClear();
    store.demoAttachmentType = null;
    document.body.innerHTML = '<div data-testid="ob-a"></div><div data-testid="ob-b"></div>';
    document.body.querySelectorAll('[data-testid]').forEach(node => {
      node.getBoundingClientRect = () => ({ left: 20, top: 20, right: 100, bottom: 60, width: 80, height: 40 });
    });
    wrapper = mount(OnboardingTour);
    store.isActive = true;
    await flushPromises();
  });

  afterEach(() => {
    restoreScrollIntoView?.();
    wrapper?.unmount();
    wrapper = null;
  });

  it('человек ушёл на чужую страницу - тур завершается, а не висит поверх неё', async () => {
    expect(store.isActive).toBe(true);

    await navigateTo('/personal-cabinet');

    expect(store.isActive).toBe(false);
  });

  it('переход, затеянный самим туром, обучение не прерывает', async () => {
    store.pendingSegment = true;
    store.currentIndex = 2;

    await navigateTo('/center');

    expect(store.isActive).toBe(true);
  });

  it('навигация на ту же страницу тур не трогает', async () => {
    await navigateTo('/news');

    expect(store.isActive).toBe(true);
  });

  it.each(['Error500', 'Maintenance', 'Forbidden', 'NotFound', 'NotFoundCatchAll'])('technical route %s does not complete an auto tour', async name => {
    store.isManual = false;
    mocks.afterEachHandlers.forEach(fn => fn({ path: '/technical', name }));
    await flushPromises();
    expect(store.isActive).toBe(false);
    expect(store.markCompleted).not.toHaveBeenCalled();
  });

  it.each([false, true])('Esc на переходе закрывает тур с учётом способа запуска (ручной %s)', async (manual) => {
    store.isManual = manual;
    let finish;
    mocks.router.push.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    mocks.driver.activeIndex = 1;
    store.advanceSegment.mockImplementationOnce(() => { store.currentIndex = 2; store.pendingSegment = true; });
    const moving = mocks.driver.config.onNextClick();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    finish();
    await moving;
    expect(store.isActive).toBe(false);
    if (manual) expect(store.markCompleted).not.toHaveBeenCalled();
    else expect(store.markCompleted).toHaveBeenCalledWith(false);
  });

  it.each(['reject', 'failure'])('старый %s перехода не останавливает новый ожидающий тур', async (kind) => {
    let rejectOld, resolveOld, resolveNew;
    const oldRequest = new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    const newRequest = new Promise((resolve) => { resolveNew = resolve; });
    mocks.router.push.mockReturnValueOnce(oldRequest).mockReturnValueOnce(newRequest);
    const beginBoundary = () => {
      mocks.driver.activeIndex = 1;
      store.advanceSegment.mockImplementationOnce(() => { store.currentIndex = 2; store.pendingSegment = true; });
      return mocks.driver.config.onNextClick();
    };
    const oldMove = beginBoundary();
    store.stop();
    store.currentIndex = 0;
    store.pendingSegment = false;
    store.isActive = true;
    await flushPromises();
    const newMove = beginBoundary();
    if (kind === 'reject') rejectOld(new Error('old navigation'));
    else resolveOld({ type: 4 });
    await oldMove;
    expect(store.isActive).toBe(true);
    expect(store.pendingSegment).toBe(true);
    resolveNew();
    await newMove;
  });

  it('неудавшаяся текущая навигация предлагает восстановление вместо ложного завершения', async () => {
    mocks.router.push.mockResolvedValueOnce({ type: 4 });
    mocks.driver.activeIndex = 1;
    store.advanceSegment.mockImplementationOnce(() => { store.currentIndex = 2; store.pendingSegment = true; });
    await mocks.driver.config.onNextClick();
    expect(store.isActive).toBe(true);
    expect(mocks.driver.config.steps[0].popover.title).toBe('Не удалось открыть шаг');
  });

  it('afterEach с failure не применяет маршрут, на который переход не состоялся', async () => {
    mocks.afterEachHandlers.forEach((fn) => fn({ path: '/center' }, { path: '/news' }, { type: 4 }));
    await flushPromises();
    expect(store.isActive).toBe(true);
  });
});

describe('OnboardingTour - закрытие финального шага до конца анимации', () => {
  let stop;

  beforeEach(async () => {
    restoreScrollIntoView = installScrollIntoView();
    mocks.afterEachHandlers = [];
    mocks.route.path = '/news';
    store.isActive = false;
    store.steps = [...steps, {
      id: 'finish', route: '/news', element: '[data-testid="ob-start-button"]',
      title: 'Готово!', description: 'Финал', celebrate: true,
    }];
    store.currentIndex = 1;
    store.pendingSegment = false;
    store.skippedIndexes = [];
    store.isManual = true;
    store.markCompleted.mockClear();
    stop = vi.spyOn(store, 'stop');
    document.body.innerHTML = '<div data-testid="ob-b"></div><button data-testid="ob-start-button"></button>';
    document.body.querySelectorAll('[data-testid]').forEach(node => {
      node.getBoundingClientRect = () => ({ left: 20, top: 20, right: 100, bottom: 60, width: 80, height: 40 });
    });
    wrapper = mount(OnboardingTour);
    store.isActive = true;
    await flushPromises();
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    stop.mockRestore();
    restoreScrollIntoView?.();
    store.isActive = false;
    store.steps = steps;
    document.body.innerHTML = '';
  });

  async function jumpToFinish() {
    // Продолжили со второго шага. Финал тоже на /news, но в другом сегменте.
    const previous = mocks.driver.config;
    expect(mocks.driver.activeIndex).toBe(1);
    const popover = document.createElement('div');
    const title = document.createElement('div');
    const description = document.createElement('div');
    const footer = document.createElement('div');
    const footerButtons = document.createElement('div');
    footer.append(footerButtons);
    popover.append(title, description, footer);
    document.body.append(popover);
    previous.onPopoverRender({ wrapper: popover, title, description, footer, footerButtons });
    const finish = [...popover.querySelectorAll('.ob-popover__steps-item')]
      .find(button => button.textContent === 'Готово!');
    finish.click();
    await flushPromises();
    const current = mocks.driver.config;
    expect(current).not.toBe(previous);
    expect(current.steps.map(step => step.popover.title)).toEqual(['Готово!']);
    expect(store.currentStep.id).toBe('finish');
    expect(store.isActive).toBe(true);
    expect(store.markCompleted).not.toHaveBeenCalled();
    // До фиксации подсветки driver.js может удалить поповер без onDestroyed.
    const onDestroyed = current.onDestroyed;
    current.onDestroyed = undefined;
    return { current, onDestroyed };
  }

  it('быстрое «Готово» завершает ручной курс и не сохраняет позицию без onDestroyed', async () => {
    const { current } = await jumpToFinish();
    await current.onNextClick();
    await flushPromises();
    expect(store.isActive).toBe(false);
    expect(store.markCompleted.mock.calls).toEqual([[true]]);
    expect(stop.mock.calls).toEqual([[true]]);
  });

  it('запоздалый onDestroyed не дублирует финал и не закрывает следующий запуск', async () => {
    const { current, onDestroyed } = await jumpToFinish();
    await current.onNextClick();
    await flushPromises();
    expect(store.isActive).toBe(false);
    expect(store.markCompleted.mock.calls).toEqual([[true]]);
    store.currentIndex = 0;
    store.isActive = true;
    await flushPromises();
    expect(mocks.driver.config).not.toBe(current);
    onDestroyed();
    await flushPromises();
    expect(store.isActive).toBe(true);
    expect(store.currentIndex).toBe(0);
    expect(store.markCompleted.mock.calls).toEqual([[true]]);
    expect(stop.mock.calls).toEqual([[true]]);
  });

  it.each([true, false])('Esc на финале оставляет паузу без отметки о завершении (ручной %s)', async manual => {
    store.isManual = manual;
    const { onDestroyed } = await jumpToFinish();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushPromises();
    expect(store.isActive).toBe(false);
    onDestroyed();
    await flushPromises();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalledWith(true);
    expect(store.markCompleted.mock.calls).toEqual(manual ? [] : [[false]]);
  });
});

describe('OnboardingTour - пауза между показом карточки и окончанием подсветки', () => {
  let stop, paused;

  beforeEach(() => {
    restoreScrollIntoView = installScrollIntoView();
    mocks.afterEachHandlers = [];
    mocks.route.path = '/news';
    store.isActive = false;
    store.steps = steps.map(step => ({ ...step, route: '/news' }));
    store.pendingSegment = false;
    store.skippedIndexes = [];
    store.markCompleted.mockClear();
    paused = [];
    const original = store.stop;
    stop = vi.spyOn(store, 'stop').mockImplementation(function pause(finished = false) {
      // Настоящий store.stop сохраняет позицию до деактивации тура.
      if (!finished) paused.push(this.currentStep.id);
      original.call(this);
    });
    document.body.innerHTML = '<div data-testid="ob-a"></div><div data-testid="ob-b"></div><div data-testid="ob-c"></div>';
    document.body.querySelectorAll('[data-testid]').forEach(node => {
      node.getBoundingClientRect = () => ({ left: 20, top: 20, right: 100, bottom: 60, width: 80, height: 40 });
    });
    wrapper = mount(OnboardingTour);
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    stop.mockRestore();
    restoreScrollIntoView?.();
    store.isActive = false;
    store.steps = steps;
    document.body.innerHTML = '';
  });

  function render(config, index) {
    mocks.driver.activeIndex = index;
    const popover = document.createElement('div');
    const title = document.createElement('div');
    const description = document.createElement('div');
    const footer = document.createElement('div');
    const footerButtons = document.createElement('div');
    footer.append(footerButtons);
    popover.append(title, description, footer);
    document.body.append(popover);
    config.onPopoverRender({ wrapper: popover, title, description, footer, footerButtons });
  }

  async function begin(index, manual = true) {
    store.isManual = manual;
    store.currentIndex = index;
    store.isActive = true;
    await flushPromises();
    const config = mocks.driver.config;
    render(config, index);
    return config;
  }

  it.each([
    [0, 'Esc', false], [0, 'крестик', true],
    [2, 'Esc', true], [2, 'крестик', false],
  ])('сохраняет показанный второй шаг при переходе с индекса %i и закрытии через %s', async (from, action, manual) => {
    const config = await begin(from, manual);
    render(config, 1);
    expect(store.currentIndex).toBe(from);
    if (action === 'Esc') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    else config.onDestroyStarted();
    expect(store.isActive).toBe(false);
    config.onHighlighted();
    await flushPromises();
    expect(paused).toEqual(['b']);
    expect(store.currentIndex).toBe(1);
    expect(store.markCompleted.mock.calls).toEqual(manual ? [] : [[false]]);
  });

  it('до показа новой карточки сохраняет предыдущую, даже если индекс Driver уже сменился', async () => {
    await begin(2);
    mocks.driver.activeIndex = 1;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(paused).toEqual(['c']);
  });

  it('не переносит позицию на другой шаг при изменении состава курса', async () => {
    const config = await begin(0);
    render(config, 1);
    store.steps[1] = { ...store.steps[1], id: 'replacement' };
    config.onDestroyStarted();
    expect(paused).toEqual(['a']);
  });

  it('крестик уже снятого тура не закрывает новый запуск и не восстанавливает старую позицию', async () => {
    const previous = await begin(2);
    render(previous, 1);
    store.isActive = false;
    await begin(0);
    previous.onDestroyStarted();
    expect(store.isActive).toBe(true);
    expect(store.currentIndex).toBe(0);
    expect(paused).toEqual([]);
  });
});
