import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import CreateApplication from '../CreateApplication.vue';
import { hasParkedInput, unfinishedEntry } from '../attachmentEntryState';
import { submissionComposition } from '../submittedForm';

vi.mock('@/api/client', () => ({ apiRequest: async () => ({ ok: true, json: async () => [] }) }));
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ token: 'test', userId: 7, userPayload: { user_id: 7 }, isAuthenticated: true }),
}));
vi.mock('@/stores/permissions', () => ({ usePermissionsStore: () => ({ effective: {}, denied: [], hasPermission: () => false }) }));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }));
vi.mock('@/api/blacklist', () => ({
  checkPersonBlacklist: vi.fn(), checkVehicleBlacklist: vi.fn(),
}));

enableAutoUnmount(afterEach);
beforeEach(() => { setActivePinia(createPinia()); });

async function open(type = 'items') {
  const { vm } = shallowMount(CreateApplication, {
    global: { stubs: { BlankSelector: false, ItemsForm: false, EmployeeForm: false, VehicleForm: false } },
  });
  await flushPromises();
  const attachments = ['a', 'b'].map(local_id => ({ id: 8, local_id, attachment_type: type }));
  const items = label => [{ id: 1, itemName: label, quantity: 1 }];
  await vm.applyDraftData({
    attachments,
    itemsByAttachment: { a: items('А'), b: items('Б') },
    vehiclesByAttachment: { a: [], b: [] }, employeesByAttachment: { a: [], b: [] },
  });
  await flushPromises();
  return vm;
}
async function select(vm, index) {
  await vm.handleAttachmentSelected({ ...vm.attachments[index] });
  await flushPromises();
}

describe('Редактор строки при переключении вложений', () => {
  it('держит правку только у выбранного списка и учитывает её при сверке отправки', async () => {
    const vm = await open();
    const editor = vm.$refs.itemsForm;
    editor.editItem(vm.items[0]);
    editor.tempItems[0].itemName = 'Первая правка';
    await select(vm, 1);
    expect(editor.editingItem).toBeNull();
    expect(hasParkedInput(vm)).toBe(true);
    expect(submissionComposition(vm)).toBeNull();
    editor.editItem(vm.items[0]);
    editor.tempItems[0].itemName = 'Вторая правка';
    await select(vm, 0);
    expect(editor.editingItem).toBe(vm.items[0]);
    expect(editor.tempItems[0].itemName).toBe('Первая правка');
    editor.cancelEdit();
    await select(vm, 1);
    expect(editor.tempItems[0].itemName).toBe('Вторая правка');
    editor.cancelEdit();
    expect(hasParkedInput(vm)).toBe(false);
    expect(submissionComposition(vm)).not.toBeNull();
  });

  it.each(['cars', 'people'])('%s — места проезда сами по себе не мешают сверке отправки', async type => {
    const vm = await open(type);
    const editor = type === 'cars' ? vm.$refs.vehicleForm : vm.$refs.employeeForm;
    editor.selectedPassageTables = [5];
    await select(vm, 1);
    expect(editor.selectedPassageTables).toEqual([]);
    expect(hasParkedInput(vm)).toBe(false);
    expect(submissionComposition(vm)).not.toBeNull();
    await select(vm, 0);
    expect(editor.selectedPassageTables).toEqual([5]);
  });

  it('перед отправкой указывает исходное вложение и различает добавление и правку', async () => {
    const vm = await open();
    const editor = vm.$refs.itemsForm;
    vm.attachments[0].attachment_display_name = 'Поставка';
    await select(vm, 0);
    editor.editItem(vm.items[0]);
    expect(unfinishedEntry(vm)).toContain('примените или отмените');
    await select(vm, 1);
    expect(unfinishedEntry(vm)).toBe('Во вложении «Поставка» примените или отмените правку строки.');
    await select(vm, 0);
    editor.cancelEdit();
    expect(unfinishedEntry(vm)).toBeNull();
    editor.tempItems[0].itemName = 'Новая строка';
    await select(vm, 1);
    expect(unfinishedEntry(vm)).toContain('добавьте запись');
  });

  it.each(['items', 'people', 'cars'])('не отправляет прежнюю строку при незавершённой правке %s', async type => {
    const vm = await open(type);
    const validate = vi.spyOn(vm, 'validateAllFields');
    const send = vi.spyOn(vm, 'sendCompleteApplication').mockResolvedValue();
    const recover = vi.spyOn(vm, 'recoverSubmittedCommand').mockResolvedValue(false);
    if (type === 'items') {
      vm.$refs.itemsForm.editItem(vm.items[0]);
    } else if (type === 'people') {
      vm.employeesByAttachment.a = [{ id: 7, lastName: 'Учебный' }];
      vm.$refs.employeeForm.editingEmployee = vm.employeesByAttachment.a[0];
    } else {
      vm.vehiclesByAttachment.a = [{ id: 7, mark: 'Учебная' }];
      vm.$refs.vehicleForm.editingVehicle = vm.vehiclesByAttachment.a[0];
    }
    await select(vm, 1);
    await vm.submitApplication();
    expect(recover).toHaveBeenCalledOnce();
    expect(validate).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(vm.isSubmitting).toBe(false);
  });

  it('показывает номер открытого вложения и актуальное имя после переименования', async () => {
    const vm = await open();
    await select(vm, 1);
    vm.$refs.itemsForm.editItem(vm.items[0]);
    expect(unfinishedEntry(vm)).toContain('Во вложении №2 ');
    vm.attachments[1].attachment_display_name = 'Старое';
    vm.handleAttachmentRenamed({ attachment: vm.selectedAttachment, display_name: 'Поставка оборудования' });
    await select(vm, 0);
    expect(unfinishedEntry(vm)).toContain('«Поставка оборудования»');
  });

  it('поиск марки без выбора не блокирует подачу при переходе к другому вложению', async () => {
    const vm = await open('cars');
    const car = vm.$refs.vehicleForm;
    car.toggleMarkDropdown();
    car.markSearch = 'ма';
    car.toggleMarkDropdown();
    await select(vm, 1);
    expect(unfinishedEntry(vm)).toBeNull();
    expect(hasParkedInput(vm)).toBe(false);
    await select(vm, 0);
    expect(car.markSearch).toBe('ма');
    car.selectMark({ name: 'Учебная', id: 8 });
    await select(vm, 1);
    expect(unfinishedEntry(vm)).toContain('добавьте запись');
  });

  it.each(['remove', 'reset', 'close', 'replace'])('забывает правки после %s', async mode => {
    const vm = await open();
    vm.$refs.itemsForm.tempItems[0].itemName = 'Без добавления';
    await select(vm, 1);
    expect(hasParkedInput(vm)).toBe(true);
    if (mode === 'remove') vm.handleAttachmentRemoved(vm.attachments[0]);
    if (mode === 'reset') vm.clearAllAttachments();
    if (mode === 'close') vm.closeApplicationForm();
    if (mode === 'replace') await vm.applyPendingDuplicate({ attachments: [...vm.attachments] }, 'replace');
    await flushPromises();
    expect(hasParkedInput(vm)).toBe(false);
    if (mode === 'replace') expect(vm.$refs.itemsForm.tempItems[0].itemName).toBe('');
  });

  it.each(['cars', 'people'])('%s — сверяет места по каждому вложению, включая свёрнутое', async type => {
    const vm = await open(type);
    await select(vm, 1);
    await select(vm, 0);
    const editor = type === 'cars' ? vm.$refs.vehicleForm : vm.$refs.employeeForm;
    editor.selectedPassageTables = [3, 5];
    const sent = submissionComposition(vm);
    expect(sent).not.toBeNull();
    await select(vm, 1);
    expect(submissionComposition(vm)).toBe(sent);
    editor.selectedPassageTables = [7];
    await select(vm, 0);
    expect(submissionComposition(vm)).not.toBe(sent);
    await select(vm, 1);
    editor.selectedPassageTables = [];
    await select(vm, 0);
    editor.selectedPassageTables = [5, 3];
    expect(submissionComposition(vm)).toBe(sent);
  });

  it.each(['cars', 'people'])('%s — сохраняет изменённый после отправки формат или гражданство', async type => {
    const vm = await open(type);
    await select(vm, 1);
    await select(vm, 0);
    const editor = type === 'cars' ? vm.$refs.vehicleForm : vm.$refs.employeeForm;
    const entries = [{ id: 1, is_default: true }, { id: 2 }];
    const field = type === 'cars' ? 'selectedFormat' : 'selectedCitizenship';
    const list = type === 'cars' ? entries.map(format => ({ format, cells: [] })) : entries;
    vm.trackSubmittedForm({ key: 'first' });
    if (type === 'cars') editor.availableFormats = list;
    else editor.availableCitizenships = list;
    editor[field] = list[0];
    await select(vm, 1);
    expect(submissionComposition(vm)).toBe(vm._submitted.composition);
    editor[field] = list[1];
    await select(vm, 0);
    vm.handleSubmissionResult({ application_id: 1, application_number: '001' }, 'first');
    expect(vm.showSuccessModal).toBe(false);
    expect(vm.submissionChanges?.number).toBe('001');
    vm.startNewApplication();
    await select(vm, 1);
    expect(editor[field]).toEqual(list[1]);
  });
});
