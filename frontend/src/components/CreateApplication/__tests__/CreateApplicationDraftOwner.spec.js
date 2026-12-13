import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { enableAutoUnmount, shallowMount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import { webcrypto } from 'node:crypto';
import { apiRequest } from '@/api/client';
import { prepareApplicationCommand, finishApplicationCommand } from '@/services/applicationCommand';
import CreateApplication from '../CreateApplication.vue';
import { putPendingDuplicate, takePendingDuplicate, clearPendingDuplicate } from '../pendingDuplicate';

// За одним устройством могут работать посменно. Даже свои старые данные
// из хранилищ браузера не должны попадать в новую форму.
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
    if (url === '/applications/operations/status') {
      return Promise.resolve({ ok: true, json: async () => ({
        state: 'committed', result: { application_id: 91, application_number: 'RECOVERED-91' },
      }) });
    }
    if (url === '/user-data') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(PROFILE) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
  }),
}));
vi.mock('@/api/directory', () => ({
  suggestOrganizations: vi.fn().mockResolvedValue({ items: [], canonical: '', matched: false }),
  suggestCompanies: vi.fn().mockResolvedValue({ items: [], canonical: '', matched: false }),
}));
vi.mock('@/stores/permissions', () => ({
  usePermissionsStore: () => ({ hasPermission: () => true }),
}));

let auth;
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }));

const CHUZHOY_DRAFT = {
  ownerId: 42,
  organization: 'Отдел контроля доступа',
  organizationId: 5,
  company: 'Бюро пропусков',
  companyId: 6,
  message: 'черновик соседа по смене',
};

async function mountForm() {
  const wrapper = shallowMount(CreateApplication, { global: { stubs: { teleport: true } } });
  await flushPromises();
  return wrapper;
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  sessionStorage.clear();
  auth = reactive({
    token: 'test-token',
    userPayload: { user_id: 7, sid: 'session-one' },
    get userId() { return this.userPayload?.user_id; },
    get isAuthenticated() { return Boolean(this.token && this.userId); },
  });
  clearPendingDuplicate();
});

describe('CreateApplication - данные принадлежат только открытой форме', () => {
  it('проверяет исход подачи по ключу, без восстановления ввода и повторной отправки', async () => {
    vi.stubGlobal('crypto', webcrypto);
    try {
      const scope = 'application.submit';
      const command = await prepareApplicationCommand(scope, { message: 'Ввод из закрытой формы', file_ids: [17] });
      finishApplicationCommand(command, 503);
      const metadata = JSON.parse(sessionStorage.getItem(command.storeKey));
      expect(metadata).toEqual({ key: command.key, hash: expect.stringMatching(/^[0-9a-f]{64}$/), status: 'unknown' });
      apiRequest.mockClear();

      const w = await mountForm();
      await vi.waitFor(() => expect(w.vm.createdApplicationNumber).toBe('RECOVERED-91'));
      const status = apiRequest.mock.calls.filter(([url]) => url === '/applications/operations/status');
      expect(status).toHaveLength(1);
      expect(JSON.parse(status[0][1].body)).toEqual({ key: command.key, scope });
      expect(apiRequest.mock.calls.some(([url]) => url === '/applications/submit-complete-application')).toBe(false);
      expect(w.vm.showSuccessModal).toBe(true);
      expect(w.vm.message).toBe('');
      expect(w.vm.applicationFileIds).toEqual([]);
      expect(sessionStorage.getItem(command.storeKey)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([42, 7, undefined])('не читает старый черновик и дубль с ownerId=%s', async ownerId => {
    const legacy = JSON.stringify({
      ...CHUZHOY_DRAFT, ownerId,
      attachments: [{ local_id: 'old', attachment_type: 'cars' }],
    });
    const keys = ['draftApplicationState', 'pendingDuplicateState'];
    for (const storage of [localStorage, sessionStorage]) {
      for (const key of keys) storage.setItem(key, legacy);
    }
    const reads = vi.spyOn(Storage.prototype, 'getItem');
    try {
      const w = await mountForm();
      expect(w.vm.organization).toBe(PROFILE.organization);
      expect(w.vm.company).toBe(PROFILE.company);
      expect(w.vm.message).toBe('');
      expect(w.vm.attachments).toEqual([]);
      expect(w.vm.showDuplicateConflict).toBe(false);
      for (const key of keys) expect(reads).not.toHaveBeenCalledWith(key);
    } finally {
      reads.mockRestore();
    }
  });

  it('после закрытия даже тот же работник получает чистую форму с профилем', async () => {
    const first = await mountForm();
    first.vm.organization = 'Ручной ввод';
    first.vm.message = 'моя заявка';
    first.vm.attachments = [{ local_id: 'a1', attachment_type: 'cars' }];
    await flushPromises();
    first.unmount();
    const next = await mountForm();
    expect(next.vm.organization).toBe(PROFILE.organization);
    expect(next.vm.message).toBe('');
    expect(next.vm.attachments).toEqual([]);
    for (const storage of [localStorage, sessionStorage]) {
      expect(storage.getItem('draftApplicationState')).toBeNull();
      expect(storage.getItem('pendingDuplicateState')).toBeNull();
    }
  });

  it('дубль другого работника не подхватывается', async () => {
    expect(putPendingDuplicate({ message: 'дубль', attachments: [{ local_id: 'old', attachment_type: 'cars' }] })).toBe(true);
    auth.userPayload = { user_id: 42, sid: 'session-two' };
    const w = await mountForm();
    expect(w.vm.message).toBe('');
    expect(w.vm.attachments).toEqual([]);
    expect(takePendingDuplicate()).toBeNull();
  });

  it.each([
    ['смене работника', { user_id: 42, sid: 'session-one' }],
    ['смене сеанса', { user_id: 7, sid: 'session-two' }],
    ['выходе', null],
  ])('очищает ввод и открытый конфликт при %s', async (_, nextUser) => {
    const w = await mountForm();
    await w.vm.applyDraftData({
      message: 'Первая смена', organization: 'Ввод первой смены',
      attachments: [{ local_id: 'a1', attachment_type: 'cars' }],
      vehiclesByAttachment: { a1: [{ id: 1, mark: 'Марка' }] },
    });
    w.vm.applicationFileIds = [17];
    expect(putPendingDuplicate({ attachments: [{ local_id: 'd1', attachment_type: 'people' }] })).toBe(true);
    await w.vm.checkPendingDuplicate();
    expect(w.vm.showDuplicateConflict).toBe(true);
    expect(w.vm.message).toBe('Первая смена');
    auth.userPayload = nextUser;
    if (!nextUser) auth.token = null;
    await flushPromises();
    expect(w.vm.message).toBe('');
    expect(w.vm.organization).not.toBe('Ввод первой смены');
    expect(w.vm.attachments).toEqual([]);
    expect(w.vm.selectedAttachment).toBeNull();
    expect(w.vm.vehiclesByAttachment).toEqual({});
    expect(w.vm.applicationFileIds).toEqual([]);
    expect(w.vm.showDuplicateConflict).toBe(false);
    expect(w.vm.pendingDuplicate).toBeNull();
    expect(takePendingDuplicate()).toBeNull();
  });
});
