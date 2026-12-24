import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { enableAutoUnmount, shallowMount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import CreateApplication from '../CreateApplication.vue';
import { putPendingDuplicate, takePendingDuplicate, clearPendingDuplicate } from '../pendingDuplicate';

// #1457. Дубль из памяти применяется после профиля. Ручной выбор организации
// по праву application.organization.override не должен смешиваться с ID из профиля.
const PROFILE = {
  organization: 'Своя Орг из профиля',
  organization_id: 11,
  company: 'Своя Компания',
  company_id: 22,
  last_name: 'Профилев',
  first_name: 'Профиль',
  middle_name: 'Профильевич',
  phone: '9990000000',
};

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn((url) => {
    if (url === '/user-data') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(PROFILE) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
  }),
}));
vi.mock('@/stores/auth', () => ({
  useAuthStore: vi.fn().mockReturnValue({ token: 'test-token', userPayload: { user_id: 7 }, userId: 7, isAuthenticated: true }),
}));
vi.mock('@/api/directory', () => ({
  suggestOrganizations: vi.fn().mockResolvedValue({ items: [], canonical: '', matched: false }),
  suggestCompanies: vi.fn().mockResolvedValue({ items: [], canonical: '', matched: false }),
}));
vi.mock('@/stores/permissions', () => ({
  usePermissionsStore: () => ({ hasPermission: () => true }),
}));

function stageDuplicate(fields) {
  expect(putPendingDuplicate({ ...fields, attachments: [{ local_id: 'd1', attachment_type: 'cars' }] })).toBe(true);
}

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  sessionStorage.clear();
  clearPendingDuplicate();
});

describe('CreateApplication - дубль и профиль (#1457)', () => {
  it('введённая вручную чужая организация не затирается значением из профиля', async () => {
    stageDuplicate({
      organization: 'Чужая Орг руками',
      organizationId: null,
      company: 'Чужая Компания руками',
      companyId: null,
    });

    const w = shallowMount(CreateApplication);
    await flushPromises();

    await vi.waitFor(() => expect(w.vm.organization).toBe('Чужая Орг руками'));
    expect(takePendingDuplicate()).toBeNull();
    expect(w.vm.company).toBe('Чужая Компания руками');
    // Идентификатор ручного ввода пуст - наименование ещё не сопоставлено справочнику,
    // и пара «id + название» обязана остаться согласованной, а не смешаться с профилем.
    expect(w.vm.organizationId).toBeNull();
    expect(w.vm.companyId).toBeNull();
  });

  it('ФИО и телефон из дубля тоже переживают загрузку профиля', async () => {
    stageDuplicate({ responsiblePerson: 'Черновиков Черновик', phoneNumber: '+7 (911) 111-11-11' });

    const w = shallowMount(CreateApplication);
    await flushPromises();

    await vi.waitFor(() => expect(w.vm.responsiblePerson).toBe('Черновиков Черновик'));
    expect(w.vm.phoneNumber).toContain('911');
  });

  it('без дубля поля заполняются профилем, как и раньше', async () => {
    const w = shallowMount(CreateApplication);
    await flushPromises();

    expect(w.vm.organization).toBe(PROFILE.organization);
    expect(w.vm.organizationId).toBe(PROFILE.organization_id);
    expect(w.vm.company).toBe(PROFILE.company);
    expect(w.vm.responsiblePerson).toBe('Профилев Профиль Профильевич');
  });

  it('при ошибке профиля дубль всё равно применяется', async () => {
    const { apiRequest } = await import('@/api/client');
    apiRequest.mockImplementationOnce(() => Promise.reject(new Error('сеть отвалилась')));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stageDuplicate({ organization: 'Чужая Орг руками', responsiblePerson: 'Черновиков Ч.' });

    const w = shallowMount(CreateApplication);
    await flushPromises();

    await vi.waitFor(() => expect(w.vm.organization).toBe('Чужая Орг руками'));
    expect(takePendingDuplicate()).toBeNull();
    expect(w.vm.responsiblePerson).toBe('Черновиков Ч.');
  });
});
