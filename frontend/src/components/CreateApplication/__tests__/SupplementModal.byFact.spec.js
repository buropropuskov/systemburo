import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createSupplement } from '@/api/applications';
import { BY_FACT_ALREADY_ADDED, hasByFactVehicle } from '@/utils/byFactVehicle';
import ApplicationConfirmation from '../ApplicationConfirmation.vue';
import SupplementModal from '../SupplementModal.vue';
import VehicleForm from '../VehicleForm.vue';

const notify = vi.fn();
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }));
vi.mock('@/api/client', () => ({ apiRequest: async () => ({ ok: true, json: async () => ({ allowed: false }) }) }));
vi.mock('@/api/applications', () => ({ createSupplement: vi.fn() }));
vi.mock('@/services/applicationCommand', () => ({
  prepareApplicationCommand: async () => ({ key: 'test-key' }),
  finishApplicationCommand: vi.fn(),
  rememberApplicationCommandDraft: vi.fn(),
  restoreApplicationCommandDraft: async () => null,
  recoverApplicationCommand: async () => null,
}));

const fact = { plateNumber: 'По факту', mark: 'Модель' };
const numbered = { plateNumber: 'А 000 АА 000', mark: 'По факту' };
const attachments = ['cars', 'cars', 'people', 'items'].map((type, i) => ({
  id: i + 1, attachment_type: type, entry_date_from: '2026-09-05', entry_date_to: '2026-09-05',
}));

enableAutoUnmount(afterEach);
beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  vi.setSystemTime(new Date('2026-09-05T06:00:00Z'));
});
afterEach(() => vi.useRealTimers());

async function open() {
  const wrapper = shallowMount(SupplementModal, {
    props: { show: true, application: { id: 8, application_number: 'Т-8' }, attachments },
    global: { stubs: { teleport: true } },
  });
  await flushPromises();
  return wrapper;
}

async function select(wrapper, id) {
  wrapper.vm.onAttachmentChange(id);
  await wrapper.vm.$nextTick();
}

async function emitCar(wrapper, event, row) {
  wrapper.getComponent(VehicleForm).vm.$emit(event, row);
  await wrapper.vm.$nextTick();
}

async function confirm(wrapper) {
  wrapper.getComponent(ApplicationConfirmation).vm.$emit('update:modelValue', { version: 1, hash: 'test' });
  await wrapper.vm.$nextTick();
}

describe('Машины «По факту» в дополнении заявки', () => {
  it('передаёт в ручной ввод только «По факту» из другого списка и освобождает лимит при удалении', async () => {
    const w = await open();
    await emitCar(w, 'vehicle-added', numbered);
    await emitCar(w, 'vehicle-added', fact);
    const original = w.vm.currentRows[1];
    await select(w, 2);
    expect(w.getComponent(VehicleForm).props('existingVehicles')).toEqual([original]);
    await emitCar(w, 'vehicle-added', fact);
    expect(w.vm.currentRows).toEqual([]);
    expect(w.vm.rowsByAttachment[1][1]).toBe(original);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ bold: BY_FACT_ALREADY_ADDED }));

    await select(w, 1);
    w.vm.deleteRow(original.id);
    await select(w, 2);
    expect(w.getComponent(VehicleForm).props('existingVehicles')).toEqual([]);
    await emitCar(w, 'vehicle-added', fact);
    expect(w.vm.buildAdditions().map(a => a.vehicles.map(v => v.car_number))).toEqual([
      [numbered.plateNumber], [fact.plateNumber],
    ]);
  });

  it('из каталога берёт одну машину без номера за всю пачку и не теряет обычные машины', async () => {
    const w = await open();
    await emitCar(w, 'vehicles-added', [fact, { plateNumber: 'ПО  ФАКТУ' }, numbered]);
    expect(w.vm.currentRows).toMatchObject([fact, numbered]);
    await select(w, 2);
    await emitCar(w, 'vehicles-added', [fact, numbered]);
    expect(w.vm.currentRows).toMatchObject([numbered]);
    expect(w.vm.totalRows).toBe(3);
  });

  it('разрешает правку самой машины, но не позволяет превратить другую в «По факту»', async () => {
    const w = await open();
    await emitCar(w, 'vehicle-added', fact);
    const row = w.vm.currentRows[0];
    expect(hasByFactVehicle(w.getComponent(VehicleForm).props('existingVehicles'), row)).toBe(false);
    await emitCar(w, 'vehicle-updated', { ...row, mark: 'Другая' });
    expect(w.vm.currentRows[0].mark).toBe('Другая');
    await select(w, 2);
    await emitCar(w, 'vehicle-added', numbered);
    const current = w.vm.currentRows[0];
    expect(hasByFactVehicle(w.getComponent(VehicleForm).props('existingVehicles'), current)).toBe(true);
    await emitCar(w, 'vehicle-updated', { ...current, ...fact });
    expect(w.vm.currentRows).toMatchObject([numbered]);
  });

  it('не учитывает поля сотрудников и ТМЦ как номера машин', async () => {
    const w = await open();
    await select(w, 3);
    w.vm.addRows([{ number: 'По факту' }, { number: 'По факту' }]);
    await select(w, 4);
    w.vm.addRow({ itemName: 'По факту', number: 'По факту', quantity: 1 });
    await select(w, 1);
    expect(w.getComponent(VehicleForm).props('existingVehicles')).toEqual([]);
    await emitCar(w, 'vehicle-added', fact);
    expect(w.vm.currentRows).toMatchObject([fact]);
    expect(w.vm.totalRows).toBe(4);
    expect(notify).not.toHaveBeenCalled();
  });

  it('не отправляет восстановленный набор с двумя машинами «По факту», даёт исправить его', async () => {
    const w = await open();
    w.vm.restoreSupplement({
      selectedAttachmentId: 1, rowIdCounter: 3, comment: '',
      rowsByAttachment: { 1: [{ ...fact, id: 1 }], 2: [{ ...fact, id: 2 }] },
    });
    await flushPromises();
    await confirm(w);
    expect(w.vm.submitHint).toBe(BY_FACT_ALREADY_ADDED);
    await w.vm.submit();
    expect(createSupplement).not.toHaveBeenCalled();
    expect(w.vm.totalRows).toBe(2);
    await emitCar(w, 'vehicle-updated', { ...numbered, id: 1 });
    await confirm(w);
    expect(w.vm.canSubmit).toBe(true);
  });

  it('после отказа из-за машины в исходной заявке сохраняет оба списка и комментарий', async () => {
    const w = await open();
    await emitCar(w, 'vehicle-added', fact);
    await select(w, 2);
    await emitCar(w, 'vehicle-added', numbered);
    const additions = w.vm.buildAdditions();
    await w.get('[data-testid="supplement-comment"]').setValue('Дополнительный рейс');
    await confirm(w);
    const message = 'В заявке может быть только одна машина «По факту».';
    createSupplement.mockRejectedValueOnce(Object.assign(new Error(message), { status: 400 }));
    await w.vm.submit();
    expect(createSupplement).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ bold: message, type: 'error' }));
    expect(w.emitted('close')).toBeUndefined();
    expect(w.emitted('submitted')).toBeUndefined();
    expect(w.vm.buildAdditions()).toEqual(additions);
    expect(w.vm.comment).toBe('Дополнительный рейс');
    expect(w.vm.selectedAttachmentId).toBe(2);
    expect(w.vm.submitting).toBe(false);
  });
});
