import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { apiRequest } from '@/api/client';
import eventStream from '@/services/eventStream';
import CarsTable from '../CarsTable.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/services/eventStream', () => ({
  default: {
    connect: vi.fn(), disconnect: vi.fn(),
    subscribe: vi.fn(() => vi.fn()), onStatus: vi.fn(() => vi.fn()),
  },
}));

enableAutoUnmount(afterEach);

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

const first = { tableName: 'first', tableId: 11 };
const second = { tableName: 'second', tableId: 22 };
const initialPost = () => ({
  tableData: {
    table: { id: 11, name: 'first', row_density: 'compact' },
    fields: [{ field_name: 'company', is_visible: false }],
  },
  organizations: Promise.resolve([{ id: 5, name: 'Отдел' }]),
  unloadPlaces: Promise.resolve([{ id: 3, name: 'Склад', is_active: false }]),
});
const mountTable = props => shallowMount(CarsTable, { props: { ...first, ...props } });
const calls = url => apiRequest.mock.calls.filter(([path]) => path === url).length;
const ok = data => ({ ok: true, json: async () => data });

function respond(path) {
  if (path === '/organizations') return ok([{ id: 9, name: 'Отдел' }]);
  if (path === '/unload-places') return ok([{ id: 4, name: 'Площадка' }]);
  if (path.startsWith('/system-tables/')) return ok({ table: { row_density: 'normal' }, fields: [] });
  if (path.startsWith('/cars/active-for-table/')) {
    return ok([{ id: Number(path.split('/').at(-1)), car_number: 'Тест', organization: 'Отдел', organization_id: 7 }]);
  }
  return ok([]);
}

describe('CarsTable — начальная загрузка поста', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    apiRequest.mockImplementation(respond);
  });

  afterEach(() => vi.restoreAllMocks());

  it('использует исходные справочники и настройки только при открытии', async () => {
    const orgs = deferred();
    const wrapper = mountTable({ initialPost: { ...initialPost(), organizations: orgs.promise } });
    await flushPromises();
    expect(calls('/organizations')).toBe(0);
    expect(wrapper.vm.itemsData).toEqual([]);
    orgs.resolve([{ id: 5, name: 'Отдел' }]);
    await flushPromises();
    expect(calls('/organizations')).toBe(0);
    expect(calls('/unload-places')).toBe(0);
    expect(calls('/system-tables/11')).toBe(0);
    expect(calls('/cars/active-for-table/11')).toBe(1);
    expect(calls('/cars/unload-places')).toBe(1);
    expect(calls('/cars/history/current-status')).toBe(1);
    expect(wrapper.vm.itemsData[0].organization_id).toBe('5');
    expect(wrapper.vm.allUnloadingPlaces[0]).toMatchObject({ id: 3, is_active: false });
    expect(wrapper.vm.fieldsVisibility.company).toBe(false);
    expect(wrapper.vm.rowDensity).toBe('compact');

    await wrapper.vm.loadData();
    expect(wrapper.vm.itemsData[0].organization_id).toBe('9');
    expect(wrapper.vm.allUnloadingPlaces[0].id).toBe(4);
    expect(wrapper.vm.rowDensity).toBe('normal');
    eventStream.subscribe.mock.calls.find(([scope]) => scope === 'tables:11')[1]();
    await flushPromises();
    expect(calls('/organizations')).toBe(2);
    expect(calls('/unload-places')).toBe(2);
    expect(calls('/system-tables/11')).toBe(1);
    expect(calls('/cars/active-for-table/11')).toBe(3);
  });

  it('показывает машины при отказе обоих справочников без повторного запроса', async () => {
    const post = { ...initialPost(), organizations: Promise.resolve(null), unloadPlaces: Promise.resolve(null) };
    const wrapper = mountTable({ initialPost: post });
    await flushPromises();
    expect(calls('/organizations')).toBe(0);
    expect(calls('/unload-places')).toBe(0);
    expect(wrapper.vm.itemsData[0].organization_id).toBe(7);
    expect(wrapper.vm.allUnloadingPlaces).toEqual([]);
  });

  it.each([undefined, initialPost()])('сам загружает справочники без подходящего поста (%#)', async post => {
    const wrapper = mountTable({ ...second, initialPost: post });
    await flushPromises();
    expect(calls('/organizations')).toBe(1);
    expect(calls('/unload-places')).toBe(1);
    expect(calls('/system-tables/22')).toBe(1);
    expect(wrapper.vm.itemsData[0]).toMatchObject({ id: 22, organization_id: '9' });
  });

  it('при смене поста не применяет старый список мест и не начинает загрузку строк повторно', async () => {
    const places = deferred();
    const wrapper = mountTable({ initialPost: { ...initialPost(), unloadPlaces: places.promise } });
    await flushPromises();
    await wrapper.setProps(second);
    await flushPromises();
    places.resolve([{ id: 3 }]);
    await flushPromises();
    expect(calls('/cars/active-for-table/11')).toBe(0);
    expect(calls('/cars/active-for-table/22')).toBe(1);
    expect(wrapper.vm.allUnloadingPlaces[0].id).toBe(4);
    expect(wrapper.vm.itemsData[0].id).toBe(22);
  });

  it('сохраняет строки при сбое обновления своего поста, но очищает их до ответа нового ID', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const wrapper = mountTable({ initialPost: initialPost() });
    await flushPromises();
    const vm = wrapper.vm;
    expect(vm.displayItems.map(car => car.id)).toEqual([11]);
    vm.toggle(11);
    vm.openVehicleDetails(vm.itemsData[0]);
    expect(vm.selectedCount).toBe(1);
    expect(vm.showVehicleDetails).toBe(true);

    const next = deferred();
    apiRequest.mockImplementation(path => {
      if (path === '/cars/active-for-table/11') return { ok: false, status: 503 };
      if (path === '/cars/active-for-table/22') return next.promise;
      return respond(path);
    });
    await vm.silentRefresh();
    expect(errors).toHaveBeenCalled();
    expect(vm.displayItems.map(car => car.id)).toEqual([11]);
    errors.mockClear();
    await wrapper.setProps({ tableId: 22 });
    await flushPromises();
    expect(calls('/cars/active-for-table/22')).toBe(1);
    expect(vm.displayItems).toEqual([]);
    expect(vm.selectedCount).toBe(0);
    expect(vm.selectedVehicle).toBeNull();
    expect(vm.showVehicleDetails).toBe(false);
    next.resolve({ ok: false, status: 503 });
    await flushPromises();
    expect(errors).toHaveBeenCalled();
    expect(vm.itemsData).toEqual([]);
    expect(calls('/cars/history/current-status')).toBe(1);
  });

  it('после ухода не применяет организации и не запускает запросы связей и статусов', async () => {
    const orgs = deferred();
    const wrapper = mountTable({ initialPost: { ...initialPost(), organizations: orgs.promise } });
    await flushPromises();
    expect(calls('/cars/active-for-table/11')).toBe(1);
    const vm = wrapper.vm;
    wrapper.unmount();
    orgs.resolve([{ id: 5, name: 'Отдел' }]);
    await flushPromises();
    expect(vm.itemsData).toEqual([]);
    expect(calls('/cars/unload-places')).toBe(0);
    expect(calls('/cars/history/current-status')).toBe(0);
  });

  it('поздние строки и настройки ручного обновления не меняют новый пост и не продолжают загрузку', async () => {
    const wrapper = mountTable({ initialPost: initialPost() });
    await flushPromises();
    const rows = deferred();
    const settings = deferred();
    apiRequest.mockClear();
    apiRequest.mockImplementation(path => {
      if (path === '/cars/active-for-table/11') return rows.promise;
      if (path === '/system-tables/11') return settings.promise;
      return respond(path);
    });
    const refresh = wrapper.vm.loadData();
    await flushPromises();
    expect(calls('/cars/active-for-table/11')).toBe(1);
    expect(calls('/system-tables/11')).toBe(1);
    await wrapper.setProps(second);
    await flushPromises();
    expect(wrapper.vm.refreshing).toBe(false);
    rows.resolve(ok([{ id: 11, car_number: 'Тест' }]));
    settings.resolve(ok(initialPost().tableData));
    await refresh;
    expect(wrapper.vm.itemsData.map(item => item.id)).toEqual([22]);
    expect(wrapper.vm.rowDensity).toBe('normal');
    expect(wrapper.vm.fieldsVisibility).toEqual({});
    expect(calls('/organizations')).toBe(1);
    expect(calls('/cars/unload-places')).toBe(1);
    expect(calls('/cars/history/current-status')).toBe(1);
  });
});
