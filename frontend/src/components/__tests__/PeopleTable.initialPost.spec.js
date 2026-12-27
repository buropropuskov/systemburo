import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { apiRequest } from '@/api/client';
import eventStream from '@/services/eventStream';
import PeopleTable from '../PeopleTable.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/services/eventStream', () => ({
  default: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    subscribe: vi.fn(() => vi.fn()),
    onStatus: vi.fn(() => vi.fn()),
  },
}));

enableAutoUnmount(afterEach);

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
const ok = data => ({ ok: true, json: async () => data });
const posts = {
  first: { table: { id: 11, name: 'first', row_density: 'compact' }, fields: [{ field_name: 'position', is_visible: false }] },
  second: { table: { id: 22, name: 'second' }, fields: [] },
};
const initialPost = organizations => ({ tableData: posts.first, organizations });
const mountTable = props => shallowMount(PeopleTable, { props: { tableName: 'first', ...props } });
const calls = url => apiRequest.mock.calls.filter(([path]) => path === url);

function respond(path) {
  if (path.startsWith('/system-tables/name/')) return ok(posts[path.split('/').at(-1)]);
  if (path === '/organizations') return ok([{ id: 9, name: 'Отдел' }]);
  if (path.startsWith('/employees/active-for-table/')) {
    return ok([{ id: Number(path.split('/').at(-1)), organization: 'Отдел', organization_id: 7 }]);
  }
  return ok([]);
}

describe('PeopleTable — начальные данные поста', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    apiRequest.mockImplementation(respond);
  });

  it('использует таблицу и ожидает справочник родителя только при открытии', async () => {
    const orgs = deferred();
    const wrapper = mountTable({ initialPost: initialPost(orgs.promise) });
    await flushPromises();
    expect(calls('/organizations')).toHaveLength(0);
    orgs.resolve([{ id: 5, name: 'Отдел' }]);
    await flushPromises();
    expect(calls('/system-tables/name/first')).toHaveLength(0);
    expect(calls('/organizations')).toHaveLength(0);
    expect(calls('/employees/active-for-table/11')).toHaveLength(1);
    expect(calls('/employees/history/current-status')).toHaveLength(1);
    expect(wrapper.vm.itemsData[0].organization_id).toBe('5');
    expect(wrapper.vm.fieldsVisibility.position).toBe(false);
    expect(wrapper.vm.rowDensity).toBe('compact');
    expect(eventStream.subscribe).toHaveBeenCalledWith('tables:11', expect.any(Function));

    await wrapper.vm.loadData();
    expect(wrapper.vm.itemsData[0].organization_id).toBe('9');
    eventStream.subscribe.mock.calls[0][1]();
    await flushPromises();
    expect(calls('/system-tables/name/first')).toHaveLength(2);
    expect(calls('/organizations')).toHaveLength(2);
    expect(calls('/employees/active-for-table/11')).toHaveLength(3);
  });

  it('при сбое справочника показывает строки с исходным id организации без второго запроса', async () => {
    const wrapper = mountTable({ initialPost: initialPost(Promise.resolve(null)) });
    await flushPromises();
    expect(calls('/organizations')).toHaveLength(0);
    expect(wrapper.vm.itemsData[0].organization_id).toBe(7);
    expect(wrapper.vm.isLoading).toBe(false);
    expect(wrapper.vm.refreshing).toBe(false);
  });

  it('при несовпадении имени загружает собственные данные и не ждёт чужой справочник', async () => {
    const wrapper = mountTable({ tableName: 'second', initialPost: initialPost(deferred().promise) });
    await flushPromises();
    expect(calls('/system-tables/name/second')).toHaveLength(1);
    expect(calls('/organizations')).toHaveLength(1);
    expect(wrapper.vm.currentTableId).toBe(22);
    expect(wrapper.vm.itemsData[0].organization_id).toBe('9');
  });

  it('при возврате к прежнему имени не использует начальный снимок повторно', async () => {
    const orgs = Promise.resolve([{ id: 5, name: 'Отдел' }]);
    const wrapper = mountTable({ initialPost: initialPost(orgs) });
    await flushPromises();
    await wrapper.setProps({ tableName: 'second' });
    await flushPromises();
    await wrapper.setProps({ tableName: 'first' });
    await flushPromises();
    expect(calls('/system-tables/name/first')).toHaveLength(1);
    expect(calls('/organizations')).toHaveLength(2);
    expect(wrapper.vm.itemsData[0].organization_id).toBe('9');
  });

  it('смена поста прерывает начальную загрузку и отбрасывает запоздавший справочник', async () => {
    const orgs = deferred();
    const wrapper = mountTable({ initialPost: initialPost(orgs.promise) });
    await flushPromises();
    const [, options] = calls('/system-tables')[0];
    expect(options.keepDefaultTimeout).toBe(true);
    await wrapper.setProps({ tableName: 'second' });
    expect(options.signal.aborted).toBe(true);
    await flushPromises();
    orgs.resolve([{ id: 5, name: 'Отдел' }]);
    await flushPromises();
    expect(calls('/employees/active-for-table/11')).toHaveLength(0);
    expect(calls('/employees/history/current-status')).toHaveLength(1);
    expect(wrapper.vm.organizationsMap).toEqual({ 9: 'Отдел' });
    expect(wrapper.vm.itemsData.map(row => row.id)).toEqual([22]);
    expect(wrapper.vm.isLoading).toBe(false);
    expect(wrapper.vm.refreshing).toBe(false);
  });

  it('при уходе отменяет запрос строк и не начинает чтение статусов даже при позднем ответе', async () => {
    const rows = deferred();
    apiRequest.mockImplementation(path => path === '/employees/active-for-table/11' ? rows.promise : respond(path));
    const wrapper = mountTable({ initialPost: initialPost(Promise.resolve([])) });
    await flushPromises();
    const [, options] = calls('/employees/active-for-table/11')[0];
    wrapper.unmount();
    expect(options.signal.aborted).toBe(true);
    rows.resolve(ok([{ id: 12 }]));
    await flushPromises();
    expect(calls('/employees/history/current-status')).toHaveLength(0);
  });

  it('старый ответ при ручном обновлении не меняет новый пост и не запускает запрос строк', async () => {
    const wrapper = mountTable();
    await flushPromises();
    const table = deferred();
    apiRequest.mockImplementation(path => path === '/system-tables/name/first' ? table.promise : respond(path));
    const refreshing = wrapper.vm.loadData();
    await flushPromises();
    expect(wrapper.vm.refreshing).toBe(true);
    await wrapper.setProps({ tableName: 'second' });
    await flushPromises();
    expect(wrapper.vm.refreshing).toBe(false);
    table.resolve(ok(posts.first));
    await refreshing;
    expect(wrapper.vm.currentTableId).toBe(22);
    expect(wrapper.vm.fieldsVisibility).toEqual({});
    expect(wrapper.vm.itemsData.map(row => row.id)).toEqual([22]);
    expect(calls('/employees/active-for-table/11')).toHaveLength(1);
    expect(calls('/employees/history/current-status')).toHaveLength(2);
  });

  it('после нового чтения игнорирует запоздавшие статусы и сохраняет строки при тихом сбое', async () => {
    const statuses = deferred();
    apiRequest.mockImplementation(path => path === '/employees/history/current-status' ? statuses.promise : respond(path));
    const wrapper = mountTable({ initialPost: initialPost(Promise.resolve(null)) });
    await flushPromises();
    expect(calls('/employees/history/current-status')).toHaveLength(1);
    apiRequest.mockImplementation(path => path === '/employees/history/current-status'
      ? ok([{ employee_id: 11, territory_status: 1 }]) : respond(path));
    await wrapper.vm.silentRefresh();
    statuses.resolve(ok([{ employee_id: 11, territory_status: 2 }]));
    await flushPromises();
    expect(wrapper.vm.itemsData[0].territory_status).toBe(1);

    apiRequest.mockImplementation(path => path === '/employees/active-for-table/11' ? { ok: false } : respond(path));
    await wrapper.vm.silentRefresh();
    expect(wrapper.vm.itemsData[0]).toMatchObject({ id: 11, territory_status: 1 });
  });
});
