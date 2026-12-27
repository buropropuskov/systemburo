import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import { apiRequest } from '@/api/client';
import TablesComponent from '../TablesComponent.vue';
import PeopleTable from '../PeopleTable.vue';
import CarsTable from '../CarsTable.vue';
import FactTable from '../FactTable.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/services/eventStream', () => ({
  default: {
    connect: vi.fn(), disconnect: vi.fn(),
    subscribe: vi.fn(() => vi.fn()), onStatus: vi.fn(() => vi.fn()),
  },
}));

const ok = data => ({ ok: true, json: async () => data });
const orgs = [{ id: 1, name: 'Организация' }];
const places = [{ id: 2, is_active: true }, { id: 3, is_active: false }];
const calls = path => apiRequest.mock.calls.filter(([url]) => url === path);
const delayed = new Map();
let wrapper;

// Заглушка намеренно возвращает ответ даже после отмены. Компонент должен
// проверить актуальность и при чтении тела, и перед следующим запросом.
function hold(path) {
  let release;
  delayed.set(path, new Promise(resolve => { release = resolve; }));
  return release;
}

function openPost(tableName = 'first', realTables = false) {
  const route = reactive({ params: { tableName } });
  const router = { push: vi.fn() };
  wrapper = shallowMount(TablesComponent, {
    global: {
      stubs: {
        PeopleTable: !realTables, CarsTable: !realTables, FactTable: !realTables,
        RouterLink: true, teleport: true,
      },
      mocks: { $route: route, $router: router },
    },
  });
  return { route, router };
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  apiRequest.mockReset();
  apiRequest.mockImplementation(async path => {
    if (delayed.has(path)) {
      const reply = delayed.get(path);
      delayed.delete(path);
      return reply;
    }
    if (path === '/users/me') return ok({ id: 1, username: 'test' });
    if (path.startsWith('/system-tables/name/')) {
      const name = path.split('/').pop();
      const cars = name === 'cars';
      return ok({
        table: { id: 7, name, table_type: cars ? 'cars' : 'people', show_fact_table: cars },
        fields: [],
      });
    }
    if (path === '/organizations') return ok(orgs);
    if (path === '/unload-places') return ok(places);
    return ok([]);
  });
});

afterEach(() => {
  if (wrapper?.exists()) wrapper.unmount();
  delayed.clear();
  vi.restoreAllMocks();
});

describe('Загрузка поста', () => {
  it('пост сотрудников разделяет первое чтение с фильтрами, поздний профиль не запускает его снова', async () => {
    const profile = hold('/users/me');
    const directory = hold('/organizations');
    openPost('first', true);
    await flushPromises();
    const people = wrapper.getComponent(PeopleTable);
    expect(people.props('initialPost').tableData.table.name).toBe('first');
    expect(calls('/system-tables')).toHaveLength(1);
    directory(ok(orgs));
    await flushPromises();
    expect(calls('/employees/active-for-table/7')).toHaveLength(1);
    profile(ok({ id: 9 }));
    await flushPromises();
    expect(people.props('currentUserId')).toBe(9);
    expect(wrapper.vm.organizations).toEqual(orgs);
    for (const path of ['/users/me', '/system-tables/name/first', '/organizations', '/companies']) {
      expect(calls(path)).toHaveLength(1);
      expect(calls(path)[0][1]).toMatchObject({ signal: expect.any(AbortSignal), keepDefaultTimeout: true });
    }
    expect(calls('/unload-places')).toHaveLength(0);
  });

  it('обе таблицы машин получают один исходный список мест, а фильтр исключает архив', async () => {
    const directory = hold('/organizations');
    const unloading = hold('/unload-places');
    openPost('cars', true);
    await flushPromises();
    const post = wrapper.getComponent(CarsTable).props('initialPost');
    expect(wrapper.getComponent(FactTable).props('initialPost')).toBe(post);
    expect(calls('/unload-places')).toHaveLength(1);
    expect(calls('/organizations')).toHaveLength(1);
    unloading(ok(places));
    await expect(post.unloadPlaces).resolves.toEqual(places);
    directory(ok(orgs));
    await flushPromises();
    expect(wrapper.vm.unloadPlaces).toEqual([places[0]]);
    expect(calls('/unload-places')).toHaveLength(1);
    expect(calls('/organizations')).toHaveLength(1);
    expect(calls('/cars/active-for-table/7')).toHaveLength(1);
    expect(calls('/cars/fact-for-table/7')).toHaveLength(1);
    await wrapper.getComponent(FactTable).vm.handleManualRefresh();
    await flushPromises();
    expect(calls('/unload-places')).toHaveLength(2);
    expect(calls('/organizations')).toHaveLength(2);
    expect(calls('/cars/fact-for-table/7')).toHaveLength(2);
  });

  it('при смене поста игнорирует запоздалый профиль и отказ в открытии прежнего поста', async () => {
    const profile = hold('/users/me');
    const first = hold('/system-tables/name/first');
    const { route, router } = openPost();
    route.params.tableName = 'next';
    await flushPromises();
    expect(calls('/users/me')[0][1].signal.aborted).toBe(true);
    expect(calls('/system-tables/name/first')[0][1].signal.aborted).toBe(true);
    first({ ok: false, status: 404 });
    profile(ok({ id: 99 }));
    await flushPromises();
    expect(router.push).not.toHaveBeenCalled();
    expect(wrapper.vm.currentUserId).toBe(1);
    expect(wrapper.vm.tableSystemName).toBe('next');
    expect(calls('/system-tables/name/next')).toHaveLength(1);
  });

  it('ручное обновление заменяет старую цепочку, пока та читает тело ответа', async () => {
    const directory = hold('/organizations');
    openPost();
    await flushPromises();
    const first = wrapper.vm.initialPost;
    let finish;
    const body = new Promise(resolve => { finish = resolve; });
    directory(ok(body));
    await flushPromises();
    await wrapper.vm.refreshData();
    expect(calls('/organizations')[0][1].signal.aborted).toBe(true);
    finish([{ id: 99 }]);
    await expect(first.organizations).resolves.toBeNull();
    await flushPromises();
    expect(wrapper.vm.organizations).toEqual(orgs);
    expect(calls('/system-tables/name/first')).toHaveLength(2);
    expect(calls('/companies')).toHaveLength(1);
    expect(calls('/users/me')).toHaveLength(1);
    expect(wrapper.emitted('refresh-data')).toHaveLength(1);
  });

  it('при уходе прерывает незавершённые запросы и не запрашивает следующие справочники', async () => {
    const profile = hold('/users/me');
    const directory = hold('/organizations');
    const unloading = hold('/unload-places');
    openPost('cars');
    await flushPromises();
    const post = wrapper.vm.initialPost;
    wrapper.unmount();
    for (const path of ['/users/me', '/organizations', '/unload-places']) {
      expect(calls(path)[0][1].signal.aborted).toBe(true);
    }
    profile(ok({ id: 9 }));
    directory(ok(orgs));
    unloading(ok(places));
    await expect(post.organizations).resolves.toBeNull();
    await expect(post.unloadPlaces).resolves.toBeNull();
    await flushPromises();
    expect(calls('/companies')).toHaveLength(0);
    expect(calls('/system-tables/name/cars')).toHaveLength(1);
  });

  it('ошибка текущего справочника не блокирует следующий запрос и не вызывает второе чтение', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const directory = hold('/organizations');
    openPost('first', true);
    directory({ ok: false, status: 429 });
    await flushPromises();
    await expect(wrapper.vm.initialPost.organizations).resolves.toBeNull();
    expect(log).toHaveBeenCalledWith('Ошибка при загрузке организаций');
    expect(calls('/organizations')).toHaveLength(1);
    expect(calls('/companies')).toHaveLength(1);
    expect(calls('/employees/active-for-table/7')).toHaveLength(1);
  });

  it('после ограничения запросов при обновлении оставляет пост открытым', async () => {
    const { router } = openPost();
    await flushPromises();
    const table = hold('/system-tables/name/first');
    const refresh = wrapper.vm.refreshData();
    table({ ok: false, status: 429 });
    await refresh;
    expect(router.push).not.toHaveBeenCalled();
    expect(wrapper.vm.tableSystemName).toBe('first');
    expect(calls('/organizations')).toHaveLength(1);
  });

  it('сохраняет переход на 404 при отказе в открытии текущей таблицы', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const table = hold('/system-tables/name/first');
    const { router } = openPost();
    table({ ok: false, status: 404 });
    await flushPromises();
    expect(router.push).toHaveBeenCalledWith('/404');
    expect(calls('/organizations')).toHaveLength(0);
  });
});
