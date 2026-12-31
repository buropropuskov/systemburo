import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { useMaintenanceStore } from '@/stores/maintenance';
import GlobalSearchPanel from '../GlobalSearchPanel.vue';

const { push, notify } = vi.hoisted(() => ({ push: vi.fn(), notify: vi.fn() }));
vi.mock('@/router', () => ({ default: { push, currentRoute: { value: { path: '/center' } } } }));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }));
vi.mock('@/composables/usePermission', () => ({ usePermission: () => ({ can: () => false }) }));

const query = '8234567';
const reply = (status, body = { success: false, error: 'internal detail' }) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const empty = () => reply(200, { success: true, data: { groups: [], total: 0 } });
const found = () => reply(200, { success: true, data: { groups: [{
  type: 'applications', title: 'Заявки', items: [{ type: 'applications', id: 1, title: 'Заявка №1' }],
}], total: 1 } });

let wrapper, request, probe;
beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  request = vi.fn();
  vi.stubGlobal('fetch', request);
  probe = vi.spyOn(useMaintenanceStore(), 'fetchStatus').mockResolvedValue(false);
  wrapper = mount(GlobalSearchPanel, {
    props: { show: true, query },
    global: { stubs: { NavIcon: true, SkeletonLine: true, teleport: true } },
  });
});

afterEach(() => {
  wrapper.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function settle() {
  await vi.advanceTimersByTimeAsync(350);
  await flushPromises();
}

async function retype() {
  await wrapper.setProps({ query: '' });
  await wrapper.setProps({ query });
  await settle();
}

describe('Общий поиск при сбое', () => {
  it.each([500, 502, 503, 504])('повторяет тот же запрос после HTTP %i без перехода на страницу ошибки', async status => {
    request.mockResolvedValueOnce(reply(status)).mockResolvedValueOnce(found());
    await settle();
    expect(wrapper.text()).toContain('Не удалось выполнить поиск');
    expect(wrapper.text()).not.toContain('Ничего не найдено');
    expect(wrapper.text()).not.toContain('internal detail');
    expect(wrapper.get('input').element.value).toBe(query);
    expect(probe).toHaveBeenCalledTimes(status === 503 ? 1 : 0);
    expect(push).not.toHaveBeenCalled();
    await wrapper.get('.gsp__failure button').trigger('click');
    expect(wrapper.text()).not.toContain('Ничего не найдено');
    await settle();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toContain('/search?q=' + query + '&limit=20');
    expect(request.mock.calls[1][0]).toBe(request.mock.calls[0][0]);
    expect(wrapper.text()).toContain('Заявка №1');
    expect(wrapper.find('.gsp__failure').exists()).toBe(false);
  });

  it('сохраняет переход на страницу подтверждённых техработ', async () => {
    useMaintenanceStore().enabled = true;
    probe.mockResolvedValue(true);
    request.mockResolvedValueOnce(reply(503));
    await settle();
    expect(push).toHaveBeenCalledWith('/maintenance');
  });

  it('показывает повтор после таймаута, если пользователь не отменял поиск', async () => {
    request.mockImplementationOnce((_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await settle();
    await vi.advanceTimersByTimeAsync(10_000);
    await flushPromises();
    expect(wrapper.get('.gsp__failure button').text()).toBe('Повторить');
  });

  it('при скрытии панели останавливает запрос, при открытии ищет сохранённый текст', async () => {
    let finish;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(found());
    await settle();
    await wrapper.setProps({ show: false });
    expect(request.mock.calls[0][1].signal.aborted).toBe(true);
    finish(reply(503));
    await flushPromises();
    expect(probe).not.toHaveBeenCalled();
    await wrapper.setProps({ show: true });
    await settle();
    expect(request).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain('Заявка №1');
  });

  it('после отказа не предлагает повтор, не показывает прежние данные и не запоминает отказ', async () => {
    request.mockResolvedValueOnce(found()).mockResolvedValueOnce(reply(403))
      .mockResolvedValueOnce(empty()).mockResolvedValueOnce(empty());
    await settle();
    expect(wrapper.text()).toContain('Заявка №1');
    await wrapper.setProps({ query: '222222' });
    await settle();
    expect(wrapper.text()).toContain('Нет доступа к поиску');
    expect(wrapper.find('.gsp__failure button').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Заявка №1');
    expect(notify).not.toHaveBeenCalled();
    await retype();
    expect(wrapper.text()).toContain('Ничего не найдено');
    await wrapper.setProps({ query: '222222' });
    await settle();
    expect(request).toHaveBeenCalledTimes(4);
    expect(wrapper.text()).toContain('Ничего не найдено');
  });

  it('сохраняет в кеше действительно пустой ответ, но не ошибку внутри ответа 200', async () => {
    request.mockResolvedValueOnce(reply(200)).mockResolvedValueOnce(empty());
    await settle();
    expect(wrapper.text()).toContain('Не удалось выполнить поиск');
    await retype();
    await retype();
    expect(request).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain('Ничего не найдено');
  });

  it('не считает частичную выдачу пустой и при повторном вводе загружает её заново', async () => {
    request.mockResolvedValueOnce(reply(200, { success: true, data: { groups: [], degraded: ['applications'] } }))
      .mockResolvedValueOnce(found());
    await settle();
    expect(wrapper.text()).toContain('Не удалось опросить');
    expect(wrapper.text()).not.toContain('Ничего не найдено');
    await retype();
    expect(wrapper.text()).toContain('Заявка №1');
  });

  it('игнорирует ошибку прежнего запроса даже во время паузы перед новым', async () => {
    let reject;
    request.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; })).mockResolvedValueOnce(found());
    await settle();
    await wrapper.setProps({ query: '555555' });
    expect(request.mock.calls[0][1].signal.aborted).toBe(true);
    reject(new Error('offline'));
    await flushPromises();
    expect(wrapper.find('.gsp__failure').exists()).toBe(false);
    expect(wrapper.find('.gsp__skeleton').exists()).toBe(true);
    await settle();
    expect(wrapper.text()).toContain('Заявка №1');
  });

  it('закрытие останавливает повтор, а запоздалый результат не попадает в кеш', async () => {
    let finish;
    request.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(empty());
    await settle();
    await wrapper.get('.gsp__failure button').trigger('click');
    await settle();
    await wrapper.get('[aria-label="Закрыть результаты"]').trigger('click');
    await wrapper.setProps({ show: false, query: '' });
    expect(request.mock.calls[1][1].signal.aborted).toBe(true);
    finish(found());
    await flushPromises();
    await wrapper.setProps({ show: true, query });
    await settle();
    expect(request).toHaveBeenCalledTimes(3);
    expect(wrapper.text()).toContain('Ничего не найдено');
  });
});
