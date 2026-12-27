import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { apiRequest } from '@/api/client';
import { __resetForTests } from '@/services/eventStream';
import PeopleTable from '../PeopleTable.vue';
import CarsTable from '../CarsTable.vue';
import FactTable from '../FactTable.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn(), API_BASE_URL: '/api' }));

let source;
let wrapper;
class TestSource {
  constructor() { source = this; }
  addEventListener(type, handler) { this[type] = handler; }
  close() { this.closed = true; }
  refresh() {
    this.onmessage({ data: JSON.stringify({ scope: 'tables:42', type: 'tables.refresh' }) });
  }
}

const ok = data => ({ ok: true, json: async () => data });
const calls = path => apiRequest.mock.calls.filter(([url]) => url === path).length;
function respond(path) {
  if (path === '/events/ticket') return ok({ ticket: 'sample' });
  if (path.startsWith('/system-tables/')) return ok({ table: { id: 42, name: 'post' }, fields: [] });
  return ok([]);
}

beforeEach(() => {
  __resetForTests();
  setActivePinia(createPinia());
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
  vi.stubGlobal('EventSource', TestSource);
  apiRequest.mockReset().mockImplementation(respond);
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  source = null;
  __resetForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const cases = [
  [PeopleTable, { tableName: 'post' }, '/employees/active-for-table/42', '/employees/history/current-status', 'itemsData'],
  [CarsTable, { tableName: 'post', tableId: 42 }, '/cars/active-for-table/42', '/cars/history/current-status', 'itemsData'],
  [FactTable, { tableType: 'cars', tableId: 42 }, '/cars/fact-for-table/42', '/cars/history/current-status', 'factData'],
];

for (const [component, props, rowsPath, statusPath, rows] of cases) {
  it(`${component.name}: второе событие ждёт статусов первого и загружает новые строки`, async () => {
    wrapper = shallowMount(component, { props });
    await flushPromises();
    source.onopen();
    await flushPromises(); // Первая сверка при подключении не входит в два сигнала ниже.

    const pending = Promise.withResolvers();
    let revision = 0;
    apiRequest.mockClear().mockImplementation(path => {
      if (path === rowsPath) return ok([{ id: ++revision }]);
      if (path === statusPath && revision === 1) return pending.promise;
      return respond(path);
    });

    try {
      source.refresh();
      await flushPromises();
      expect(calls(statusPath)).toBe(1);
      expect(wrapper.vm[rows].map(row => row.id)).toEqual([1]);
      const before = apiRequest.mock.calls.length;

      // Разные тики важны: без возвращённого Promise поток уже снял бы блокировку.
      source.refresh();
      await flushPromises();
      expect(apiRequest).toHaveBeenCalledTimes(before);
    } finally {
      pending.resolve(ok([]));
      await flushPromises();
    }

    expect(calls(rowsPath)).toBe(2);
    expect(calls(statusPath)).toBe(2);
    expect(wrapper.vm[rows].map(row => row.id)).toEqual([2]);
  });
}
