import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { enableAutoUnmount, shallowMount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import CreateApplication from '../CreateApplication.vue';
import { putPendingDuplicate, takePendingDuplicate, clearPendingDuplicate } from '../pendingDuplicate';

// #952: дубль из ЛК приходит через память вкладки. Если в форме уже есть
// черновик - модалка "Заменить / Объединить / Отмена"; если пусто - берётся сразу.

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue([]) }),
}));
vi.mock('@/stores/auth', () => ({
  useAuthStore: vi.fn().mockReturnValue({ token: 'test-token', userPayload: { user_id: 7 }, userId: 7, isAuthenticated: true }),
}));

const EXISTING = {
  message: 'мой черновик',
  attachments: [{ local_id: 'a1', attachment_type: 'cars', display_name: 'Мои машины' }],
  vehiclesByAttachment: { a1: [{ id: 1, plateNumber: 'A001' }] },
};
const PENDING = {
  message: 'дубль',
  attachments: [{ local_id: 'd1', attachment_type: 'people', display_name: 'Дубль-люди' }],
  employeesByAttachment: { d1: [{ id: 1, lastName: 'Иванов' }] },
  attachmentDatesByAttachment: { d1: { isOneDay: true, singleDate: '02.07.2026' } },
};

enableAutoUnmount(afterEach);

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  sessionStorage.clear();
  clearPendingDuplicate();
});

async function mountApp() {
  const w = shallowMount(CreateApplication);
  await flushPromises();
  return w;
}

function stageDuplicate() {
  expect(putPendingDuplicate(PENDING)).toBe(true);
  for (const storage of [localStorage, sessionStorage]) {
    expect(storage.getItem('pendingDuplicateState')).toBeNull();
  }
}

async function mountConflict() {
  const w = await mountApp();
  await w.vm.applyDraftData(structuredClone(EXISTING));
  stageDuplicate();
  await w.vm.checkPendingDuplicate();
  expect(w.vm.showDuplicateConflict).toBe(true);
  return w;
}

function expectConsumed(w) {
  expect(w.vm.pendingDuplicate).toBeNull();
  expect(takePendingDuplicate()).toBeNull();
  for (const storage of [localStorage, sessionStorage]) {
    expect(storage.getItem('pendingDuplicateState')).toBeNull();
    expect(storage.getItem('draftApplicationState')).toBeNull();
  }
}

const localIds = w => w.vm.attachments.map(a => a.local_id);

describe('CreateApplication - конфликт дублирования (#952)', () => {
  it('mergeDrafts: существующее сохраняется, вложения дубля добавляются', async () => {
    const w = await mountApp();
    const merged = w.vm.mergeDrafts(EXISTING, PENDING);
    expect(merged.message).toBe('мой черновик'); // шапка/сообщение не трогаются
    expect(merged.attachments.map(a => a.local_id)).toEqual(['a1', 'd1']);
    expect(merged.vehiclesByAttachment).toEqual({ a1: [{ id: 1, plateNumber: 'A001' }] });
    expect(merged.employeesByAttachment).toEqual({ d1: [{ id: 1, lastName: 'Иванов' }] });
  });

  it('пустая форма + дубль -> берётся сразу, без модалки', async () => {
    stageDuplicate();
    const w = await mountApp();
    await vi.waitFor(() => expect(localIds(w)).toEqual(['d1']));
    expect(w.vm.showDuplicateConflict).toBe(false);
    expectConsumed(w);
  });

  it('есть черновик + дубль -> показывается модалка, данные пока прежние', async () => {
    const w = await mountConflict();
    expect(w.vm.pendingDuplicate.message).toBe(PENDING.message);
    expect(localIds(w)).toEqual(['a1']); // пока показан существующий черновик
  });

  it('Заменить -> данные целиком из дубля', async () => {
    const w = await mountConflict();

    w.vm.onDuplicateConflictReplace();
    await flushPromises();

    expect(localIds(w)).toEqual(['d1']);
    expect(w.vm.showDuplicateConflict).toBe(false);
    expectConsumed(w);
    expect(w.vm.employeesByAttachment.d1).toEqual(PENDING.employeesByAttachment.d1);
    expect(w.vm.vehiclesByAttachment.a1).toBeUndefined();
  });

  it('Объединить -> существующие + вложения дубля', async () => {
    const w = await mountConflict();

    w.vm.onDuplicateConflictMerge();
    await flushPromises();

    expect(localIds(w)).toEqual(['a1', 'd1']);
    expect(w.vm.vehiclesByAttachment.a1).toEqual(EXISTING.vehiclesByAttachment.a1);
    expect(w.vm.employeesByAttachment.d1).toEqual(PENDING.employeesByAttachment.d1);
    expect(w.vm.message).toBe('мой черновик'); // сообщение осталось прежним
    expect(w.vm.showDuplicateConflict).toBe(false);
    expectConsumed(w);
  });

  it('Отмена -> остаётся прежний черновик, дубль отброшен', async () => {
    const w = await mountConflict();

    w.vm.onDuplicateConflictCancel();
    await flushPromises();

    expect(localIds(w)).toEqual(['a1']);
    expect(w.vm.showDuplicateConflict).toBe(false);
    expectConsumed(w);
    expect(w.vm.vehiclesByAttachment.a1).toEqual(EXISTING.vehiclesByAttachment.a1);
    expect(w.vm.employeesByAttachment.d1).toBeUndefined();
  });
});
