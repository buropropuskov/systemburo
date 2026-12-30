import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import CreateApplication from '../CreateApplication.vue';
import { putPendingDuplicate } from '../pendingDuplicate';

vi.mock('@/api/client', () => ({ apiRequest: async () => ({ ok: true, json: async () => [] }) }));
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ token: 'test', userId: 7, userPayload: { user_id: 7 }, isAuthenticated: true }),
}));
vi.mock('@/stores/permissions', () => ({
  usePermissionsStore: () => ({ hasPermission: key => key === 'action.import.list' }),
}));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }));

enableAutoUnmount(afterEach);
beforeEach(() => { setActivePinia(createPinia()); });

async function openForm(draft) {
  if (draft) expect(putPendingDuplicate(draft)).toBe(true);
  const { vm } = shallowMount(CreateApplication);
  await flushPromises();
  return vm;
}

const kinds = [
  { type: 'people', list: 'employees', entity: 'Employee', field: 'lastName', link: { existingEmployeeId: 87 } },
  { type: 'cars', list: 'vehicles', entity: 'Vehicle', field: 'plateNumber', link: { existingCarId: 88 } },
  { type: 'items', list: 'items', entity: 'Item', field: 'itemName', link: { quantity: 3 } },
];

function copy({ type, list, field }) {
  return {
    attachments: [{ local_id: 'a', id: 8, attachment_type: type }],
    [list + 'ByAttachment']: { a: [{ id: 1, [field]: '001' }] },
  };
}

describe('Ключи строк в копии заявки (#3151)', () => {
  it.each(kinds)('$type — правка и удаление введённой строки не затрагивают исходную', async kind => {
    const { entity, field, list } = kind;
    const form = await openForm(copy(kind));
    form['handle' + entity + 'Added']({ [field]: '002' });
    const second = form[list][1];
    form['handle' + entity + 'Updated']({ ...second, [field]: '003' });
    expect(form[list].map(row => row[field])).toEqual(['001', '003']);
    form['delete' + entity](second.id);
    expect(form[list]).toEqual([{ id: 1, [field]: '001' }]);
  });

  it.each(kinds)('$type — замена и добавление пачки с сохранением данных строк', async kind => {
    const { entity, field, list, link } = kind;
    const form = await openForm();
    form.message = 'черновик';
    form.applicationFileIds = [15];
    await form.applyPendingDuplicate({ ...copy(kind), vehicleIdCounter: 1, employeeIdCounter: 1, itemIdCounter: 1 }, 'replace');
    form['handle' + entity + 'sAdded']([{ [field]: '002', ...link }, { [field]: '003' }]);
    expect(form.applicationFileIds).toEqual([]);
    const ids = form[list].map(row => row.id);
    expect(form[list][1]).toMatchObject(link);
    form['delete' + entity](form[list][1].id);
    expect(form[list].map(row => row[field])).toEqual(['001', '003']);
    expect(ids).toEqual([1, 2, 3]);
  });

  it.each(kinds.slice(0, 2))('$type — правка до подтверждения импорта и удаление после него', async kind => {
    const { type, entity, field, list } = kind;
    const form = await openForm(copy(kind));
    form.toggleImportMode();
    form.stageImportRows({ attachmentType: type, rows: [{ [field]: '002' }] });
    const { id } = form[list][1];
    form['handle' + entity + 'Updated']({ id, [field]: '003' });
    expect(form[list][1]).toMatchObject({ [field]: '003', isPending: true });
    form.handleImportRows({ attachmentType: type, rows: [{ [field]: '004' }] });
    expect(form.pendingImportCount).toBe(0);
    form['delete' + entity](id);
    expect(form[list].map(row => row[field])).toEqual(['001', '004']);
  });

  it('объединение учитывает все вложения, пропуски в нумерации и предварительные строки', async () => {
    const form = await openForm({ ...copy(kinds[0]), employeeIdCounter: 2 });
    form.applicationFileIds = [15];
    form.toggleImportMode();
    form.stageImportRows({ attachmentType: 'people', rows: [{ lastName: '002' }] });
    await form.applyPendingDuplicate({
      attachments: ['b', 'c'].map(local_id => ({ id: 8, local_id, attachment_type: 'people' })),
      employeesByAttachment: { b: [], c: [{ id: 9, lastName: '009' }, { id: 1, lastName: '010' }] },
    }, 'merge');
    expect(form.applicationFileIds).toEqual([15]);
    expect(form.pendingImportCount).toBe(1);
    form.handleImportRows({ attachmentType: 'people', rows: [{ lastName: '003' }] });
    expect(form.employees.map(row => row.id)).toEqual([1, 2, 10]);
    await form.handleAttachmentSelected(form.attachments[2]);
    form.handleEmployeeAdded({ lastName: '011' });
    form.deleteEmployee(form.employees[2].id);
    expect(form.employees.map(row => row.lastName)).toEqual(['009', '010']);
    expect(form.employeesByAttachment.a.map(row => row.lastName)).toEqual(['001', '002', '003']);
    expect(form.employeesByAttachment.b).toEqual([]);
  });

  it('не переиспользует номер неподтверждённой строки при восстановлении без счётчика', async () => {
    const draft = copy(kinds[0]);
    draft.employeesByAttachment.a.push({ id: 2, lastName: '002', isPending: true });
    const form = await openForm(draft);
    expect(form.pendingImportCount).toBe(1);
    form.handleImportRows({ attachmentType: 'people', rows: [{ lastName: '003' }] });
    expect(form.employees.map(row => row.id)).toEqual([1, 2, 3]);
  });

  it('у пустого списка сохраняет предыдущий счётчик, а без него начинает с единицы', async () => {
    const draft = copy(kinds[2]);
    draft.itemsByAttachment.a = [];
    const form = await openForm(draft);
    form.handleItemAdded({ itemName: '001' });
    expect(form.items[0].id).toBe(1);
    form.deleteItem(1);
    await form.applyPendingDuplicate({ attachments: [] }, 'merge');
    form.handleItemAdded({ itemName: '002' });
    expect(form.items[0].id).toBe(2);
  });
});
