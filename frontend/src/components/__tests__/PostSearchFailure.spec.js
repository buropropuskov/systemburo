import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { apiRequest } from '@/api/client';
import CarsTable from '../CarsTable.vue';
import PeopleTable from '../PeopleTable.vue';
import FactTable from '../FactTable.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/services/eventStream', () => ({
  default: {
    connect: vi.fn(), disconnect: vi.fn(),
    subscribe: vi.fn(() => vi.fn()), onStatus: vi.fn(() => vi.fn()),
  },
}));

const cars = { name: 'Машины по заявке', component: CarsTable, props: { tableName: 'post', tableId: 7 } };
const fact = { name: 'Машины по факту', component: FactTable, props: { tableType: 'cars', tableId: 7 } };
const lists = [
  cars, fact,
  { name: 'Люди по заявке', component: PeopleTable, props: { tableName: 'post' } },
  // Страница поста включает FactTable только для машин. Здесь проверяется сам компонент.
  { name: 'FactTable для людей', component: FactTable, props: { tableType: 'people', tableId: 7 } },
];
const empty = 'Нет данных по выбранным фильтрам';
const ok = (data = []) => ({ ok: true, json: async () => data });
const requests = [];
let factRows;

enableAutoUnmount(afterEach);
beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  requests.length = 0;
  factRows = [];
  apiRequest.mockImplementation(url => {
    if (url.includes('?q=')) return new Promise(resolve => requests.push({ url, resolve }));
    if (url === '/cars/fact-for-table/7') return ok(factRows);
    if (url.startsWith('/system-tables/')) return ok({ table: { id: 7, name: 'post' }, fields: [] });
    return ok();
  });
});
afterEach(() => vi.useRealTimers());

async function search({ component, props }) {
  const wrapper = mount(component, {
    props,
    global: { stubs: { teleport: true, transition: false, 'transition-group': false } },
  });
  await flushPromises();
  await wrapper.setProps({ searchQuery: '571' });
  await vi.advanceTimersByTimeAsync(220);
  return wrapper;
}

describe.each(lists)('Поиск на посту — $name', list => {
  it('показывает пустую выдачу только после успешного ответа, в том числе при повторе', async () => {
    const table = await search(list);
    expect(requests).toHaveLength(1);
    expect(table.text()).toContain('Поиск…');
    expect(table.text()).not.toContain(empty);

    requests[0].resolve({ ok: false, status: 503 });
    await flushPromises();
    expect(table.text()).not.toContain(empty);
    const failure = table.get('.post-failure[role="status"]');
    expect(failure.text()).toContain('Не удалось выполнить поиск');
    const retry = failure.get('button');
    expect(retry.text()).toBe('Повторить');

    await retry.trigger('click');
    await vi.advanceTimersByTimeAsync(220);
    expect(requests).toHaveLength(2);
    expect(requests[1].url).toBe(requests[0].url);
    expect(table.text()).toContain('Поиск…');
    expect(table.text()).not.toContain(empty);
    requests[1].resolve(ok());
    await flushPromises();
    expect(table.find('.post-failure').exists()).toBe(false);
    expect(table.text()).toContain(empty);
  });

  it('при отказе в доступе не предлагает повтор и не сообщает об отсутствии данных', async () => {
    const table = await search(list);
    requests[0].resolve({ ok: false, status: 403 });
    await flushPromises();
    const failure = table.get('.post-failure[role="status"]');
    expect(failure.text()).toBe('Нет доступа к поиску');
    expect(failure.find('button').exists()).toBe(false);
    expect(table.text()).not.toContain(empty);
  });
});

it('повтор в одной таблице поста не запускает новый поиск в соседней', async () => {
  factRows = [{ id: 17, car_number: '571', car_brand: 'Тест' }];
  const first = await search(fact);
  const second = await search(cars);
  expect(requests).toHaveLength(2);
  requests[0].resolve(ok(factRows));
  requests[1].resolve({ ok: false, status: 503 });
  await flushPromises();
  expect(first.get('.fact-item').text()).toContain('571');
  await second.get('.post-failure button').trigger('click');
  await vi.advanceTimersByTimeAsync(220);
  expect(first.get('.fact-item').text()).toContain('571');
  expect(requests.map(r => r.url)).toEqual([
    '/cars/fact-for-table/7?q=571', '/cars/active-for-table/7?q=571', '/cars/active-for-table/7?q=571',
  ]);
  requests[2].resolve(ok());
  await flushPromises();
  expect(first.get('.fact-item').text()).toContain('571');
  expect(second.text()).toContain(empty);
});
