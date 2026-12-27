import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { apiRequest } from '@/api/client';
import { createInitialCarStatus } from '@/api/initialCarStatus';
import { useAuthStore } from '@/stores/auth';
import eventStream, { __resetForTests } from '@/services/eventStream';
import TablesComponent from '../TablesComponent.vue';
import CarsTable from '../CarsTable.vue';
import FactTable from '../FactTable.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn(), API_BASE_URL: '/api' }));

const endpoint = '/cars/history/current-status';
const ok = body => ({ ok: true, json: async () => body });
const statuses = (main, fact) => [
  { car_id: 11, territory_status: main },
  { car_id: 22, territory_status: fact },
];
const reads = () => apiRequest.mock.calls.filter(([url]) => url === endpoint);
const reply = vi.fn();
let wrapper;
let source;
class TestSource {
  constructor() { source = this; }
  addEventListener(type, handler) { this[type] = handler; }
  close() { this.closed = true; }
}

beforeEach(() => {
  setActivePinia(createPinia());
  __resetForTests();
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
  vi.stubGlobal('EventSource', TestSource);
  reply.mockReset().mockImplementation(() => ok(statuses(2, 1)));
  apiRequest.mockReset().mockImplementation(async path => {
    if (path === endpoint) return reply();
    if (path === '/events/ticket') return ok({ ticket: 'sample' });
    if (path === '/users/me') return ok({ id: 1, user_type_code: 'user' });
    if (path === '/system-tables/name/cars' || path === '/system-tables/7') {
      return ok({ table: { id: 7, name: 'cars', table_type: 'cars', show_fact_table: true }, fields: [] });
    }
    if (path === '/cars/active-for-table/7') return ok([{ id: 11 }]);
    if (path === '/cars/fact-for-table/7') return ok([{ id: 22 }]);
    return ok([]);
  });
});

afterEach(() => {
  if (wrapper?.exists()) wrapper.unmount();
  wrapper = null;
  __resetForTests();
  source = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function openPost() {
  // Поток уже открыт оболочкой. Начальная сверка SSE отдельно от чтения поста.
  eventStream.connect();
  await flushPromises();
  source.onopen();
  const body = Promise.withResolvers();
  reply.mockReturnValueOnce(ok(body.promise));
  wrapper = shallowMount(TablesComponent, {
    global: {
      stubs: { CarsTable: false, FactTable: false, RouterLink: true, teleport: true },
      mocks: { $route: { params: { tableName: 'cars' } }, $router: { push: vi.fn() } },
    },
  });
  await flushPromises();
  const cars = wrapper.getComponent(CarsTable).vm;
  const fact = wrapper.getComponent(FactTable).vm;
  expect(cars.itemsData.map(row => row.id)).toEqual([11]);
  expect(fact.factData.map(row => row.id)).toEqual([22]);
  expect(reads()).toHaveLength(1);
  expect(reads()[0][1]).toMatchObject({ signal: expect.any(AbortSignal), keepDefaultTimeout: true });
  const finish = async () => {
    body.resolve(statuses(1, 2));
    await flushPromises();
  };
  return { cars, fact, finish, signal: reads()[0][1].signal };
}

describe('Статусы машин при открытии поста', () => {
  it('обе таблицы получают свои статусы из одного задержанного ответа', async () => {
    const { cars, fact, finish } = await openPost();
    await finish();
    expect(reads()).toHaveLength(1);
    expect(cars.itemsData[0]).toMatchObject({ territory_status: 1, entry_checked: true });
    expect(fact.factData[0]).toMatchObject({ territory_status: 2, exit_checked: true });
  });

  it('ручное обновление факта не отменяет чтение соседней таблицы и не ждёт старый ответ', async () => {
    const { cars, fact, finish, signal } = await openPost();
    await fact.handleManualRefresh();
    await flushPromises();
    expect(signal.aborted).toBe(false);
    expect(reads().slice(1)).toEqual([[endpoint, {}]]);
    expect(fact.factData[0].territory_status).toBe(1);
    await finish();
    expect(cars.itemsData[0].territory_status).toBe(1);
    expect(fact.factData[0].territory_status).toBe(1);
    await cars.loadData();
    expect(reads().slice(2)).toEqual([[endpoint, {}]]);
    expect(cars.itemsData[0].territory_status).toBe(2);
  });

  it('событие перечитывает обе таблицы независимо, поздний стартовый ответ их не меняет', async () => {
    const { cars, fact, finish } = await openPost();
    source.onmessage({ data: JSON.stringify({ scope: 'tables:7', type: 'tables.refresh' }) });
    await flushPromises();
    expect(reads().slice(1)).toEqual([[endpoint, {}], [endpoint, {}]]);
    await finish();
    expect(cars.itemsData[0].territory_status).toBe(2);
    expect(fact.factData[0].territory_status).toBe(1);
  });

  it('уход прерывает общий запрос и не применяет тело ответа даже при запоздалом завершении', async () => {
    const { cars, fact, finish, signal } = await openPost();
    const read = wrapper.vm.initialPost.getCarStatus;
    wrapper.unmount();
    expect(signal.aborted).toBe(true);
    await finish();
    expect(cars.itemsData[0]?.entry_checked).not.toBe(true);
    expect(fact.factData[0]?.exit_checked).not.toBe(true);
    await expect(read()).resolves.toBeNull();
    expect(reads()).toHaveLength(1);
  });

  it('после смены владельца не отдаёт предыдущий ответ, новый пост читает самостоятельно', async () => {
    const body = Promise.withResolvers();
    reply.mockReturnValueOnce(ok(body.promise));
    const read = createInitialCarStatus(new AbortController().signal);
    const previous = read();
    await flushPromises();
    useAuthStore().impersonation = { id: 2 };
    await expect(read()).resolves.toBeNull();
    const next = createInitialCarStatus(new AbortController().signal);
    await expect(next()).resolves.toEqual(statuses(2, 1));
    body.resolve(statuses(1, 2));
    await expect(previous).resolves.toBeNull();
    expect(reads()).toHaveLength(2);
  });

  it.each(['HTTP', 'сеть'])('после ошибки (%s) и после успеха нет сохранённого ответа', async kind => {
    const read = createInitialCarStatus(new AbortController().signal);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    if (kind === 'HTTP') reply.mockReturnValueOnce({ ok: false, status: 503 });
    else reply.mockRejectedValueOnce(new Error('Связь прервана'));
    await expect(Promise.all([read(), read()])).resolves.toEqual([null, null]);
    expect(reads()).toHaveLength(1);
    expect(log).toHaveBeenCalledTimes(kind === 'HTTP' ? 0 : 1);
    await expect(read()).resolves.toEqual(statuses(2, 1));
    reply.mockReturnValueOnce(ok(statuses(1, 2)));
    await expect(read()).resolves.toEqual(statuses(1, 2));
    expect(reads()).toHaveLength(3);
  });
});
