import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { apiRequest } from '@/api/client';
import { getMyPermissions } from '@/api/permissions';
import { useAuthStore } from '@/stores/auth';
import { usePermissionsStore } from '@/stores/permissions';
import eventStream, { __resetForTests } from '@/services/eventStream';
import NavMenu from '../NavMenu.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn(), API_BASE_URL: '/api' }));
vi.mock('@/api/permissions', () => ({ getMyPermissions: vi.fn() }));

let source;
let wrapper;
const tables = vi.fn();
const ok = data => ({ ok: true, json: async () => data });
const rows = name => [{ table: { name, is_active: true } }, { name: 'archive', is_active: false }];

// Подписка, очередь сигналов и resync при открытии — настоящие, сеть заменена.
class TestSource {
  constructor() { source = this; }
  addEventListener(type, handler) { this[type] = handler; }
  close() { this.closed = true; }
  refresh() {
    this.onmessage({ data: JSON.stringify({ scope: 'system-tables', type: 'system-tables.refresh' }) });
  }
}

function holdNextRead() {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  tables.mockReturnValueOnce(pending);
  return name => release(ok(rows(name)));
}

async function openMenu() {
  wrapper = shallowMount(NavMenu, {
    global: {
      mocks: {
        $bus: { on: vi.fn(), off: vi.fn() },
        $route: { path: '/news', params: {} },
        $router: { push: vi.fn() },
      },
    },
  });
  await flushPromises();
}

beforeEach(() => {
  setActivePinia(createPinia());
  useAuthStore().token = 'test';
  __resetForTests();
  source = null;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('EventSource', TestSource);
  getMyPermissions.mockReset().mockResolvedValue([{ key: 'table.first.view', value: 'allow' }]);
  tables.mockReset().mockImplementation(() => ok(rows('first')));
  apiRequest.mockReset().mockImplementation((path, options) => {
    if (path === '/events/ticket') return ok({ ticket: 'sample' });
    if (path === '/users/me') return ok({ id: 1, is_banned: false });
    if (path === '/system-tables') return tables(options);
    throw new Error('Неожиданный запрос ' + path);
  });
});

afterEach(() => {
  if (wrapper?.exists()) wrapper.unmount();
  wrapper = null;
  __resetForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Список постов в меню при подключении SSE', () => {
  it('быстрый resync заменяет первое чтение, права фильтруют уже полученный список', async () => {
    await openMenu();
    await vi.advanceTimersByTimeAsync(76);
    expect(tables).not.toHaveBeenCalled();
    source.onopen();
    await vi.advanceTimersByTimeAsync(300);
    expect(tables).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.systemTables).toEqual([rows('first')[0]]);
    expect(wrapper.vm.filteredTables).toHaveLength(1);
    getMyPermissions.mockResolvedValueOnce([]);
    await usePermissionsStore().fetchPermissions(true);
    expect(wrapper.vm.filteredTables).toEqual([]);
    expect(tables).toHaveBeenCalledTimes(1);
  });

  it('уже открытый поток не задерживает загрузку, восстановление запрашивает свежий список', async () => {
    eventStream.connect();
    await flushPromises();
    source.onopen();
    await openMenu();
    expect(tables).toHaveBeenCalledTimes(1);
    const first = source;
    first.reconnect();
    await flushPromises();
    expect(source).not.toBe(first);
    source.onopen();
    await flushPromises();
    expect(tables).toHaveBeenCalledTimes(2);
    eventStream.disconnect();
  });

  it('через 300 мс читает без потока, позднее подключение заменяет запоздалый результат', async () => {
    const finish = holdNextRead();
    await openMenu();
    expect(wrapper.vm.applicationsPollingInterval).toBeNull();
    const startCounters = vi.spyOn(wrapper.vm, 'startApplicationsPolling');
    await vi.advanceTimersByTimeAsync(299);
    expect(tables).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(tables).toHaveBeenCalledTimes(1);
    const { signal, keepDefaultTimeout } = tables.mock.calls[0][0];
    expect(keepDefaultTimeout).toBe(true);
    expect(signal.aborted).toBe(false);
    source.onopen();
    await flushPromises();
    expect(tables).toHaveBeenCalledTimes(2);
    expect(signal.aborted).toBe(true);
    finish('old');
    await flushPromises();
    expect(wrapper.vm.systemTables[0].table.name).toBe('first');
    expect(startCounters).toHaveBeenCalledTimes(1);
  });

  it('во время resync повторные сигналы дают одну следующую сверку после ответа', async () => {
    const finish = holdNextRead();
    await openMenu();
    source.onopen();
    source.refresh();
    source.refresh();
    await flushPromises();
    expect(tables).toHaveBeenCalledTimes(1);
    finish('old');
    await flushPromises();
    expect(tables).toHaveBeenCalledTimes(2);
    expect(wrapper.vm.systemTables[0].table.name).toBe('first');
  });

  it('явное чтение снимает таймер, оставляет пересинхронизацию и настоящее событие', async () => {
    await openMenu();
    await wrapper.vm.fetchSystemTables();
    await vi.advanceTimersByTimeAsync(350);
    expect(tables).toHaveBeenCalledTimes(1);
    source.onopen();
    await flushPromises();
    source.refresh();
    await flushPromises();
    expect(tables).toHaveBeenCalledTimes(3);
  });

  it('смена владельца отменяет чужое чтение и запрашивает список для новой учётки', async () => {
    const finish = holdNextRead();
    await openMenu();
    source.onopen();
    await flushPromises();
    useAuthStore().impersonation = { id: 2 };
    await flushPromises();
    expect(tables.mock.calls[0][0].signal.aborted).toBe(true);
    expect(tables).toHaveBeenCalledTimes(2);
    finish('old');
    await flushPromises();
    expect(wrapper.vm.systemTables[0].table.name).toBe('first');
  });

  it('при возврате к своему аккаунту не запрашивает посты прежнего владельца', async () => {
    const auth = useAuthStore();
    auth.token = 'x.' + btoa(JSON.stringify({ user_id: 2, impersonated_by: 1 })) + '.x';
    auth.impersonation = { id: 2 };
    await openMenu();
    source.onopen();
    await flushPromises();
    expect(tables).toHaveBeenCalledTimes(1);
    auth.impersonation = null;
    await flushPromises();
    source.refresh();
    await flushPromises();
    expect(wrapper.vm.systemTables).toEqual([]);
    expect(tables).toHaveBeenCalledTimes(1);
    auth.token = 'x.' + btoa(JSON.stringify({ user_id: 1 })) + '.x';
    await flushPromises();
    expect(tables).toHaveBeenCalledTimes(2);
  });

  it('уход до открытия снимает ожидание, не отключая поток другого компонента', async () => {
    eventStream.connect();
    await openMenu();
    await wrapper.vm.logout();
    wrapper.unmount();
    expect(source.closed).not.toBe(true);
    source.onopen();
    await vi.advanceTimersByTimeAsync(60000);
    expect(tables).not.toHaveBeenCalled();
    eventStream.disconnect();
    expect(source.closed).toBe(true);
  });

  it('уход во время загрузки отменяет запрос и ожидающие события', async () => {
    const finish = holdNextRead();
    await openMenu();
    source.onopen();
    source.refresh();
    wrapper.unmount();
    expect(tables.mock.calls[0][0].signal.aborted).toBe(true);
    finish('old');
    await vi.advanceTimersByTimeAsync(60000);
    expect(tables).toHaveBeenCalledTimes(1);
  });

  it('уход до загрузки прав не забирает чужое подключение и не запускает отложенное чтение', async () => {
    let finish;
    getMyPermissions.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    eventStream.connect();
    await openMenu();
    wrapper.unmount();
    finish([]);
    source.onopen();
    await vi.advanceTimersByTimeAsync(350);
    expect(tables).not.toHaveBeenCalled();
    expect(source.closed).not.toBe(true);
    eventStream.disconnect();
    expect(source.closed).toBe(true);
  });
});
