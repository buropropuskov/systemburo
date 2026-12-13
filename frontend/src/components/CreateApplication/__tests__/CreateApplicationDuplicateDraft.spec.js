import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { enableAutoUnmount, shallowMount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import CreateApplication from '../CreateApplication.vue';
import { putPendingDuplicate, takePendingDuplicate, clearPendingDuplicate } from '../pendingDuplicate';

// #952: при переходе на "Оформление и подача заявки" из дубликата открывается
// первое вложение сверху (раньше форма оставалась без выбранного вложения).

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue([]) }),
}));
vi.mock('@/stores/auth', () => ({
  useAuthStore: vi.fn().mockReturnValue({ token: 'test-token', userPayload: { user_id: 7 }, userId: 7, isAuthenticated: true }),
}));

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

describe('CreateApplication - открытие первого вложения из дубля (#952)', () => {
  it('дубль с вложениями -> выбрано первое (верхнее)', async () => {
    expect(putPendingDuplicate({
      message: 'дубль',
      attachments: [
        { local_id: 'a1', attachment_type: 'cars', display_name: 'Машины' },
        { local_id: 'a2', attachment_type: 'people', display_name: 'Люди' },
      ],
    })).toBe(true);

    const w = await mountApp();
    await vi.waitFor(() => expect(w.vm.selectedAttachment).toBeTruthy());
    expect(takePendingDuplicate()).toBeNull();
    expect(w.vm.selectedAttachment.local_id).toBe('a1');
  });

  it('без дубля -> вложение не выбрано', async () => {
    const w = await mountApp();
    expect(w.vm.selectedAttachment).toBeNull();
  });

  it('пустой список вложений -> вложение не выбрано', async () => {
    expect(putPendingDuplicate({ message: 'x', attachments: [] })).toBe(true);
    const w = await mountApp();
    await vi.waitFor(() => expect(w.vm.message).toBe('x'));
    expect(takePendingDuplicate()).toBeNull();
    expect(w.vm.selectedAttachment).toBeNull();
  });
});
