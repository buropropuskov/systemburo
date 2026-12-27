import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import FactTable from '../FactTable.vue';
import eventStream from '@/services/eventStream';

const request = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ apiRequest: request }));
vi.mock('@/services/eventStream', () => ({
  default: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    subscribe: vi.fn(() => vi.fn()),
    onStatus: vi.fn(() => vi.fn()),
  },
}));

const ok = data => ({ ok: true, json: async () => data });
const paths = () => request.mock.calls.map(([url]) => url);
const tableData = { table: { id: 42, table_type: 'cars' } };
function initialPost(overrides = {}) {
  return {
    tableData: { table: { ...tableData.table } },
    organizations: Promise.resolve([{ id: 7, name: 'Организация 7' }]),
    unloadPlaces: Promise.resolve([{ id: 8, name: 'Место 8', is_active: false }]),
    ...overrides,
  };
}

let wrapper;
function open(post) {
  wrapper = shallowMount(FactTable, {
    props: { tableId: 42, tableData, initialPost: post },
  });
  return wrapper.vm;
}

beforeEach(() => {
  setActivePinia(createPinia());
  eventStream.subscribe.mockClear();
  request.mockReset().mockImplementation(async path => {
    if (path === '/cars/fact-for-table/42') return ok([{ id: 1, organization: 'Организация 7' }]);
    if (path === '/cars/fact-unload-places') return ok([{ car_id: 1, unload_place_id: 8 }]);
    return ok([]);
  });
});
afterEach(() => wrapper?.unmount());

describe('FactTable — справочники при открытии поста', () => {
  it('использует исходные списки, сохраняет фильтры и подпись архивного места', async () => {
    const vm = open(initialPost());
    await flushPromises();
    expect(paths()).toEqual(['/license-plate-formats', '/cars/fact-for-table/42',
      '/cars/fact-unload-places', '/cars/history/current-status']);
    await wrapper.setProps({ selectedOrganizationIds: [7], selectedUnloadingPlaceIds: [8] });
    expect(vm.filteredData.map(row => row.id)).toEqual([1]);
    expect(vm.formatUnloadPlaces(vm.filteredData[0])).toBe('Место 8');
    await wrapper.setProps({ selectedOrganizationIds: [9] });
    expect(vm.filteredData).toEqual([]);
    await wrapper.setProps({ selectedOrganizationIds: [7], selectedUnloadingPlaceIds: [9] });
    expect(vm.filteredData).toEqual([]);
  });

  it('при отказе общих справочников продолжает загрузку строк без дублей', async () => {
    const vm = open(initialPost({ organizations: Promise.resolve(null), unloadPlaces: Promise.resolve(null) }));
    await flushPromises();
    expect(paths()).not.toContain('/organizations');
    expect(paths()).not.toContain('/unload-places');
    expect(vm.onboardingListState).toBe('ready');
  });

  it.each([undefined, initialPost({ tableData: { table: { id: 99 } } })])(
    'без подходящего поста загружает оба справочника самостоятельно (%#)', async post => {
      open(post);
      await flushPromises();
      expect(paths()).toContain('/unload-places');
      expect(paths()).toContain('/organizations');
    },
  );

  it('ручное обновление и сигнал поста повторно запрашивают справочники', async () => {
    const vm = open(initialPost());
    await flushPromises();
    await vm.handleManualRefresh();
    expect(wrapper.emitted('refresh-data')).toHaveLength(1);
    eventStream.subscribe.mock.calls.find(([scope]) => scope === 'tables:42')[1]();
    await flushPromises();
    for (const path of ['/organizations', '/unload-places']) {
      expect(paths().filter(url => url === path)).toHaveLength(2);
    }
    expect(vm.organizationsMap).toEqual({});
    expect(vm.allUnloadingPlaces).toEqual([]);
  });

  it('после ухода игнорирует места и не загружает форматы', async () => {
    const pending = Promise.withResolvers();
    const vm = open(initialPost({ unloadPlaces: pending.promise }));
    await flushPromises();
    wrapper.unmount();
    wrapper = null;
    pending.resolve([{ id: 5 }]);
    await flushPromises();
    expect(vm.allUnloadingPlaces).toEqual([]);
    expect(paths()).toEqual([]);
  });

  it('после смены поста не применяет старые организации и не продолжает прежнюю загрузку', async () => {
    const pending = Promise.withResolvers();
    const vm = open(initialPost({ organizations: pending.promise }));
    await flushPromises();
    expect(paths()).toEqual(['/license-plate-formats']);
    await wrapper.setProps({ tableId: 43, tableData: { table: { id: 43 } } });
    await flushPromises();
    const calls = paths();
    expect(calls).toContain('/cars/fact-for-table/43');
    expect(calls).not.toContain('/cars/fact-for-table/42');
    pending.resolve([{ id: 5, name: 'Старая запись' }]);
    await flushPromises();
    expect(vm.organizationsMap).toEqual({});
    expect(paths()).toEqual(calls);
  });

  it('при смене 42 → 43 без перемонтирования очищает строки и загружает новый пост один раз', async () => {
    const vm = open(initialPost());
    await flushPromises();
    expect(vm.factData.map(row => row.id)).toEqual([1]);
    expect(vm.factCarUnloadPlacesMap[1]).toHaveLength(1);
    const oldRows = Promise.withResolvers();
    const newRows = Promise.withResolvers();
    request.mockClear().mockImplementation(async path => {
      if (path === '/cars/fact-for-table/42') return oldRows.promise;
      if (path === '/cars/fact-for-table/43') return newRows.promise;
      if (path === '/organizations') return ok([{ id: 9, name: 'Организация 9' }]);
      return ok([]);
    });
    const previous = vm.silentRefresh();
    await flushPromises();
    expect(paths().at(-1)).toBe('/cars/fact-for-table/42');
    request.mockClear();
    await wrapper.setProps({ tableId: 43, tableData: { table: { id: 43, table_type: 'cars' } } });
    expect(vm.factData).toEqual([]);
    expect(vm.factCarUnloadPlacesMap).toEqual({});
    expect(vm.organizationsMap).toEqual({});
    expect(vm.isLoading).toBe(true);
    await flushPromises();
    expect(paths()).toEqual(['/unload-places', '/license-plate-formats', '/organizations', '/cars/fact-for-table/43']);
    newRows.resolve(ok([{ id: 2, organization: 'Организация 9' }]));
    await flushPromises();
    const afterLoad = paths();
    expect(vm.factData).toMatchObject([{ id: 2, organization_id: '9' }]);
    expect(vm.isLoading).toBe(false);
    oldRows.resolve(ok([{ id: 1 }]));
    await previous;
    expect(vm.factData.map(row => row.id)).toEqual([2]);
    expect(paths()).toEqual(afterLoad);
  });

  it('после ухода во время обновления не загружает историю по старым связям', async () => {
    const vm = open(initialPost());
    await flushPromises();
    const pending = Promise.withResolvers();
    request.mockClear().mockImplementation(async path =>
      path === '/cars/fact-unload-places' ? pending.promise : ok([]));
    const refresh = vm.silentRefresh();
    await flushPromises();
    expect(paths().at(-1)).toBe('/cars/fact-unload-places');
    wrapper.unmount();
    wrapper = null;
    pending.resolve(ok([{ car_id: 2, unload_place_id: 99 }]));
    await refresh;
    expect(vm.factCarUnloadPlacesMap[2]).toBeUndefined();
    expect(paths()).not.toContain('/cars/history/current-status');
  });
});
