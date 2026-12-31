import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, shallowMount } from '@vue/test-utils';
import VehicleForm from '@/components/CreateApplication/VehicleForm.vue';
import { apiRequest } from '@/api/client';
import { captureVehicle, restoreVehicle } from '../vehicleEntryState';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/api/blacklist', () => ({ checkVehicleBlacklist: async () => null }));
vi.mock('@/api/marks', () => ({ listMarks: async () => [] }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 'test' }) }));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }));

const cell = { cell_type: 'numbers', min_length: 2, max_length: 2 };
const formats = [
  { format: { id: 1, is_default: true }, cells: [cell] },
  { format: { id: 2 }, cells: [cell, cell] },
];
const row = { id: 1, plateNumber: '12 34', formatId: 2, mark: 'А', markId: 11,
  passage_tables: [21], unloadPlaces: [31] };

const wrappers = [];
async function mountEditor(ready = formats) {
  apiRequest.mockImplementation(async url => ({
    ok: true, json: async () => url === '/license-plate-formats' ? ready : [],
  }));
  const w = shallowMount(VehicleForm, { props: { applicationUnloadPlaces: [31] } });
  wrappers.push(w);
  await flushPromises();
  return w;
}
afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount();
});

describe('Ввод машины в своём вложении', () => {
  it('при одинаковых id применяет только текущую строку, проезд локален, разгрузка общая', async () => {
    const w = await mountEditor();
    const editor = w.vm;
    expect(captureVehicle(editor)).toBeNull();
    await editor.editVehicle(row);
    await w.findAll('.number__input')[1].setValue('56');
    editor.selectedPassageTables = [22];
    const first = captureVehicle(editor);
    await restoreVehicle(editor, null, null);
    expect(captureVehicle(editor)).toBeNull();
    expect(w.emitted('edit-cancelled')).toBeUndefined();

    const second = { ...row, plateNumber: '78 90', mark: 'Б', markId: 12 };
    await editor.editVehicle(second);
    await w.setProps({ applicationUnloadPlaces: [32] });
    await restoreVehicle(editor, first, row);
    expect(w.findAll('.number__input').map(input => input.element.value)).toEqual(['12', '56']);
    editor.addVehicle();
    expect(w.emitted('vehicle-updated')?.[0][0]).toMatchObject({
      id: 1, plateNumber: '12 56', mark: 'А', markId: 11, passage_tables: [22], unloadPlaces: [32],
    });
    expect(captureVehicle(editor)).toBeNull();
    expect(second.plateNumber).toBe('78 90');
  });

  it('восстанавливает недописанный номер, поиск марки и пустую разгрузку без автовыбора', async () => {
    const { vm } = await mountEditor();
    vm.selectFormat(vm.availableFormats[1]);
    expect(captureVehicle(vm)).toMatchObject({ id: null, formatId: 2 });
    vm.numberParts[0] = '4';
    vm.markSearch = 'ма';
    vm.selectedPassageTables = [9];
    const draft = captureVehicle(vm);
    vm.numberParts[0] = '5';
    vm.selectedPassageTables.push(8);
    const w = await mountEditor();
    await w.setProps({ applicationUnloadPlaces: [] });
    w.vm.attachedUnloadingPlaces = [{ id: 6 }];
    await restoreVehicle(w.vm, draft, null);
    expect(w.vm.editingVehicle).toBeNull();
    expect(w.vm.selectedUnloadingPlaces).toEqual([]);
    expect(w.vm.selectedFormat).toBe(w.vm.availableFormats[1]);
    w.vm.toggleMarkDropdown();
    await w.vm.$nextTick();
    expect(w.get('.mark__search-input').element.value).toBe('ма');
    expect(captureVehicle(w.vm)).toMatchObject({ numberParts: ['4', ''], selectedPassageTables: [9] });
    expect(w.vm.canAddVehicle).toBe(false);
  });

  it('в дубликате до первого общего выбора берёт разгрузку из актуальной строки', async () => {
    const w = await mountEditor();
    await w.setProps({ applicationUnloadPlaces: [] });
    await w.vm.editVehicle(row);
    const draft = captureVehicle(w.vm);
    await restoreVehicle(w.vm, draft, row);
    expect(w.vm.selectedUnloadingPlaces).toEqual([31]);
    await restoreVehicle(w.vm, draft, { ...row, unloadPlaces: [] });
    expect(w.vm.selectedUnloadingPlaces).toEqual([]);
  });

  it('не заменяет неизвестный формат существующей машины начальным', async () => {
    const w = await mountEditor();
    const existing = { ...row, plateNumber: 'ZZ', formatId: 99, existingCarId: 15, isExisting: true };
    await w.vm.editVehicle(existing);
    const draft = captureVehicle(w.vm);
    await restoreVehicle(w.vm, null, null);
    await restoreVehicle(w.vm, draft, existing);
    expect(w.get('.number__input').element.value).toBe('ZZ');
    expect(w.get('.number__input').element.disabled).toBe(true);
    w.vm.addVehicle();
    expect(w.emitted('vehicle-updated')[0][0]).toMatchObject({
      plateNumber: 'ZZ', formatId: 99, existingCarId: 15, isExisting: true,
    });
  });

  it('возвращает оба флага по факту и выбор существующих машин только в своё вложение', async () => {
    const w = await mountEditor();
    const vm = w.vm;
    vm.isNumberByFact = vm.isMarkByFact = true;
    const fact = captureVehicle(vm);
    await restoreVehicle(vm, null, null);
    vm.onExistingCarsSelected([{ id: 5, number: '33', mark: 'А', mark_id: 11, format_id: 1 }]);
    vm.selectedPassageTables = [7];
    const existing = captureVehicle(vm);
    await restoreVehicle(vm, fact, null);
    expect(vm.isNumberByFact && vm.isMarkByFact).toBe(true);
    expect(vm.selectedExistingCars).toEqual([]);
    await restoreVehicle(vm, existing, null);
    expect(w.emitted('by-fact-change')).toEqual([[false], [true], [false]]);
    vm.addExistingCars();
    expect(w.emitted('vehicles-added')[0][0][0]).toMatchObject({
      existingCarId: 5, plateNumber: '33', markId: 11, formatId: 1, passage_tables: [7],
    });
  });

  it('сохраняет ввод до загрузки форматов и не возвращает отменённую правку', async () => {
    const { vm } = await mountEditor();
    await vm.editVehicle(row);
    vm.numberParts[1] = '7';
    const draft = captureVehicle(vm);
    let resolve;
    const w = await mountEditor(new Promise(done => { resolve = done; }));
    const first = restoreVehicle(w.vm, draft, row);
    expect(w.vm.canAddVehicle).toBe(false);
    const again = captureVehicle(w.vm);
    await restoreVehicle(w.vm, null, null);
    const second = restoreVehicle(w.vm, again, row);
    w.vm.cancelEdit();
    resolve(formats);
    await Promise.all([first, second]);
    expect(captureVehicle(w.vm)).toBeNull();
    await restoreVehicle(w.vm, again, row);
    expect(w.vm.numberParts).toEqual(['12', '7']);
  });

  it('начатую до загрузки форматов правку читает из текущей строки, не из прошлых полей', async () => {
    let resolve;
    const { vm } = await mountEditor(new Promise(done => { resolve = done; }));
    vm.selectedMark = 'Старая';
    const previous = vm.editVehicle(row);
    const draft = captureVehicle(vm);
    await restoreVehicle(vm, null, null);
    const next = restoreVehicle(vm, draft, row);
    resolve(formats);
    await Promise.all([previous, next]);
    expect(vm.numberParts).toEqual(['12', '34']);
    expect(vm.selectedMark).toBe('А');
    expect(vm.vehicleEditPending).toBe(false);
  });
});
