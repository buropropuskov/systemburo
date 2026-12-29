import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import router from '@/router';
import { clearBugContext, loadBugContext } from '@/composables/useBugReport';
import { postSearch } from '../postSearch';

vi.mock('@/router', () => ({
  default: {
    push: vi.fn(),
    currentRoute: { value: { path: '/table/demo', fullPath: '/table/demo' } },
  },
}));

const lists = [
  ['/employees/active-for-table/', 'currentTableId'],
  ['/cars/active-for-table/', 'tableId'],
  ['/cars/fact-for-table/', 'tableId'],
];
const tables = [];
let requests;

function openTable([path, id]) {
  const table = mount({
    mixins: [postSearch(path, id)],
    props: [id, 'searchQuery', 'refreshSeq'],
    render: () => null,
  }, { props: { [id]: 7, searchQuery: '001', refreshSeq: 0 } });
  tables.push(table);
  return table;
}

beforeEach(() => {
  setActivePinia(createPinia());
  router.push.mockClear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  requests = [];
  // Имитируем даже доставку ответа после отмены. Решение о переходе принимает сам API-клиент.
  vi.stubGlobal('fetch', (url, { signal }) => new Promise((resolve, reject) => {
    requests.push({ url, signal, resolve, reject });
  }));
});

afterEach(() => {
  for (const table of tables.splice(0)) if (table.exists()) table.unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clearBugContext();
});

const failure = () => new Response(null, { status: 500 });
const success = () => new Response(JSON.stringify({ success: true, data: [{ id: 2, similar_plate: true }] }));

describe.each(lists)('Поиск на посту %s', (path, id) => {
  it('сохраняет новый результат при запоздалой ошибке прошлого поиска', async () => {
    const table = openTable([path, id]);
    await vi.advanceTimersByTimeAsync(220);
    expect(requests[0].url).toContain(path + '7?q=001');
    await table.setProps({ searchQuery: '002' });
    expect(requests[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(220);
    expect(requests[1].url).toContain(path + '7?q=002');
    requests[1].resolve(success());
    await flushPromises();
    expect([...table.vm.postMatches]).toEqual([2]);

    requests[0].resolve(failure());
    await flushPromises();
    expect(router.push).not.toHaveBeenCalled();
    expect(loadBugContext()).toBeNull();
    expect([...table.vm.postMatches]).toEqual([2]);
    expect([...table.vm.similarPostIds]).toEqual([2]);
  });

  it('при обновлении того же номера показывает ошибку только нового запроса', async () => {
    const table = openTable([path, id]);
    await vi.advanceTimersByTimeAsync(220);
    await table.setProps({ refreshSeq: 1 });
    expect(requests[0].signal.aborted).toBe(true);
    requests[0].resolve(failure());
    await flushPromises();
    expect(router.push).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(220);
    expect(requests[1].url).toBe(requests[0].url);
    requests[1].resolve(failure());
    await flushPromises();
    expect(router.push).toHaveBeenCalledExactlyOnceWith('/500');
    expect(loadBugContext()).toMatchObject({ httpStatus: 500, uiRoute: '/table/demo' });
  });
});

it('очистка и уход отменяют только поиск своего списка, включая отложенную отправку', async () => {
  const cars = openTable(lists[1]);
  const fact = openTable(lists[2]);
  await vi.advanceTimersByTimeAsync(220);
  await cars.setProps({ searchQuery: '' });
  expect(requests[0].signal.aborted).toBe(true);
  expect(requests[1].signal.aborted).toBe(false);
  fact.unmount();
  expect(requests[1].signal.aborted).toBe(true);
  for (const request of requests) request.resolve(failure());
  await flushPromises();
  expect(router.push).not.toHaveBeenCalled();
  expect(cars.vm.postMatches).toBeNull();
  await vi.advanceTimersByTimeAsync(220);
  expect(requests).toHaveLength(2);
  await cars.setProps({ searchQuery: '003' });
  cars.unmount();
  await vi.advanceTimersByTimeAsync(220);
  expect(requests).toHaveLength(2);
});

it('после смены поста игнорирует старое тело ответа, начатое до отмены', async () => {
  const table = openTable(lists[0]);
  await vi.advanceTimersByTimeAsync(220);
  let finish;
  requests[0].resolve({ ok: true, json: () => new Promise(resolve => { finish = resolve; }) });
  await flushPromises();
  await table.setProps({ currentTableId: 8 });
  await vi.advanceTimersByTimeAsync(220);
  expect(requests[1].url).toContain('/8?q=001');
  requests[1].resolve(success());
  await flushPromises();
  finish({ success: true, data: [{ id: 1 }] });
  await flushPromises();
  expect([...table.vm.postMatches]).toEqual([2]);
  expect([...table.vm.similarPostIds]).toEqual([2]);
});

it('сохраняет десятисекундный таймаут транспорта', async () => {
  openTable(lists[0]);
  await vi.advanceTimersByTimeAsync(220 + 9999);
  expect(requests[0].signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(requests[0].signal.aborted).toBe(true);
  requests[0].reject(new DOMException('Timeout', 'AbortError'));
  await flushPromises();
});
