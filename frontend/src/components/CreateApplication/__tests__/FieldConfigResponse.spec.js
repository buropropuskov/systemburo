import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useAuthStore } from '@/stores/auth';
import CreateApplication from '../CreateApplication.vue';
import SupplementModal from '../SupplementModal.vue';

vi.mock('@/router', () => ({
  default: { push: vi.fn(), currentRoute: { value: { path: '/new-application' } } },
}));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }));

const configured = {
  base: [{ key: 'position', visible: true, required: true, locked: false, requirable: true }],
  custom: [{ id: 11, label: 'Код работ', is_required: true }],
};
const json = (body, status = 200) => Response.json(body, { status });
const ok = () => json({ success: true, data: configured });
const failure = status => json({ success: false, error: 'Ошибка загрузки' }, status);

describe.each([['Подача', CreateApplication], ['Дополнение', SupplementModal]])('%s — ответ настройки полей', (_, component) => {
  let vm;
  let request;
  const load = () => component.methods.loadFieldConfig.call(vm, 17);
  function checkFields() {
    expect(vm.fieldConfigByAttachment[17]?.position?.required).toBe(true);
    if (component === CreateApplication) expect(vm.customFieldDefinitions[17]).toEqual(configured.custom);
    else expect(vm.loadingFieldConfig).toBe(false);
  }

  beforeEach(() => {
    vm = { fieldConfigByAttachment: {}, customFieldDefinitions: {}, fieldConfigSeq: 0, loadingFieldConfig: false };
    setActivePinia(createPinia());
    useAuthStore().setTokens('field-config-test');
    // Подменяем только транспорт, чтобы обработку ответа выполнял штатный клиент.
    request = vi.fn();
    vi.stubGlobal('fetch', request);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it.each([403, 404, 200])('повторно запрашивает поля после JSON-отказа с HTTP %i', async status => {
    request.mockResolvedValueOnce(failure(status)).mockResolvedValueOnce(ok());
    await load();
    expect(vm.fieldConfigByAttachment[17]).toBeUndefined();
    await load();
    expect(request).toHaveBeenCalledTimes(2);
    checkFields();
  });

  it('не заменяет успешные настройки запоздалым отказом', async () => {
    let finish;
    request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(ok());
    const first = load();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await load();
    checkFields();
    finish(failure(404));
    await first;
    checkFields();
    await load();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('не принимает настройки из неуспешного HTTP-ответа', async () => {
    request.mockResolvedValueOnce(json(configured, 404)).mockResolvedValueOnce(ok());
    await load();
    expect(vm.fieldConfigByAttachment[17]).toBeUndefined();
    await load();
    checkFields();
  });

  it('различает неполный ответ и пустые настройки', async () => {
    request.mockResolvedValueOnce(json({ success: true, data: { base: [] } }))
      .mockResolvedValueOnce(json({ success: true, data: { base: [], custom: [] } }));
    await load();
    expect(vm.fieldConfigByAttachment[17]).toBeUndefined();
    await load();
    expect(vm.fieldConfigByAttachment[17]).toEqual({});
    await load();
    expect(request).toHaveBeenCalledTimes(2);
  });
});
