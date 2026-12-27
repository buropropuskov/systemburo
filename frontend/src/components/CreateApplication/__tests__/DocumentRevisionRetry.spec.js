import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useAuthStore } from '@/stores/auth';
import CreateApplication from '../CreateApplication.vue';
import SupplementModal from '../SupplementModal.vue';

vi.mock('@/router', () => ({ default: { push: vi.fn(), currentRoute: { value: { path: '/new-application' } } } }));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }));

const first = { publication_id: 1, version: 1, hash: 'a'.repeat(64) };
const next = { publication_id: 2, version: 2, hash: 'b'.repeat(64) };
const ok = data => Response.json({ success: true, data });

function createForm(component) {
  const attachment = { id: 1, attachment_type: 'items', name: 'goods', display_name: 'ТМЦ' };
  const rows = { 1: [{ id: 1, itemName: 'Кабель', quantity: 3 }] };
  const form = Object.assign({}, ...component.mixins.map(mixin => mixin.methods), component.methods, {
    consentGiven: first, confirmationRefresh: 0,
  });
  if (component === CreateApplication) {
    Object.assign(form, {
      attachments: [attachment], itemsByAttachment: rows, applicationUnloadPlaces: [5],
      attachmentDatesByAttachment: { 1: { isOneDay: true, singleDate: '02.07.2030', startTime: '09:00', endTime: '18:00' } },
      message: 'Доставка', applicationFileIds: [17], readers: [], organization: 'Организация',
      responsiblePerson: 'Инициатор', phoneNumber: '00000000', customFieldsByAttachment: {}, customFieldDefinitions: {},
      $refs: {}, $watch: () => () => {}, validateAllFields() {}, checkVehiclesBeforeSubmit: async () => [],
      collectNewDataForBinding() {}, newVehiclesToBind: [], newEmployeesToBind: [],
    });
  } else {
    Object.assign(form, {
      application: { id: 5 }, activeAttachments: [attachment], selectedAttachmentId: 1,
      rowsByAttachment: rows, rowIdCounter: 2, comment: 'Доставка', $emit: vi.fn(),
    });
  }
  for (const key of ['canSubmit', 'submitValidation', 'totalRows', 'documentErrors']) {
    if (component.computed[key]) Object.defineProperty(form, key, { get: component.computed[key] });
  }
  return form;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2030-07-01T07:00:00Z'));
  let nonce = 0;
  vi.stubGlobal('crypto', { subtle: webcrypto.subtle, getRandomValues: bytes => bytes.fill(++nonce) });
  setActivePinia(createPinia());
  useAuthStore().setTokens('test.' + btoa(JSON.stringify({ user_id: 7 })) + '.test');
});

afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each([
  ['Заявка', CreateApplication, '/applications/submit-complete-application'],
  ['Дополнение', SupplementModal, '/applications/5/supplements'],
])('%s — повтор после конфликта редакции', (_, component, path) => {
  const application = component === CreateApplication;
  const submit = form => application ? form.submitApplication() : form.submit();

  it.each([
    ['отправляет новую редакцию после подтверждённой смены документа', true, false],
    ['принимает явный отказ даже при обрыве тела ответа', true, true],
    ['не отправляет изменённые данные при обычном 409 с тем же текстом', false, false],
  ])('%s', async (_, changed, interrupted) => {
    const form = createForm(component);
    const posts = [];
    const checks = [];
    vi.stubGlobal('fetch', async (url, options) => {
      const body = JSON.parse(options.body);
      if (url.endsWith('/applications/operations/status')) {
        checks.push(body.key);
        return ok({ state: 'unknown' });
      }
      posts.push({ url, method: options.method, body });
      if (posts.length === 1) {
        const conflict = Response.json({ success: false, error: 'Подтвердите актуальную редакцию документа' }, {
          status: 409, headers: changed ? { 'X-Document-Revision-Changed': 'true' } : {},
        });
        if (interrupted) await conflict.text();
        return conflict;
      }
      return ok(application ? { application_id: 5, application_number: 'Т-1' }
        : { supplement_id: 2, number: 1, status: 'pending' });
    });

    await submit(form);
    expect(posts).toHaveLength(1);
    expect(posts[0].url.endsWith(path)).toBe(true);
    expect(posts[0].method).toBe('POST');
    const original = posts[0].body;
    expect(original).toMatchObject({ data_approval: true, document_revision: first });
    expect(original.request_idempotency_key).toMatch(/^v1\.\d{13}\.[0-9a-f]{32}$/);
    expect(application ? original.file_ids : original.comment).toEqual(application ? [17] : 'Доставка');
    const items = application ? original.attachments[0].data.items : original.additions[0].items;
    expect(items).toMatchObject([{ name: 'Кабель', count: 3 }]);
    expect(form.consentGiven).toEqual(changed ? null : first);
    expect(form.canSubmit).toBe(!changed);

    form.consentGiven = next;
    expect(form.canSubmit).toBe(true);
    await submit(form);
    if (!changed) {
      expect(checks).toContain(original.request_idempotency_key);
      expect(posts).toHaveLength(1);
      return;
    }
    expect(posts).toHaveLength(2);
    const key = posts[1].body.request_idempotency_key;
    expect(key).toMatch(/^v1\.\d{13}\.[0-9a-f]{32}$/);
    expect(key).not.toBe(original.request_idempotency_key);
    expect(posts[1]).toEqual({
      ...posts[0], body: { ...original, document_revision: next, request_idempotency_key: key },
    });
    if (application) expect(form.showSuccessModal).toBe(true);
    else expect(form.$emit).toHaveBeenCalledWith('submitted', expect.objectContaining({ supplement_id: 2 }));
  });
});
