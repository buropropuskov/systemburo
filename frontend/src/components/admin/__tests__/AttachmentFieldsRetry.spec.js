import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { apiRequest } from '@/api/client';
import AttachmentFieldsModal from '../AttachmentFieldsModal.vue';

// Оставляем настоящий attachment-templates.js, чтобы проверять JSON, который уходит в API.
vi.mock('@/api/client', () => ({ apiRequest: vi.fn(), API_BASE_URL: '' }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }));

const createPath = '/attachments/42/custom-fields';
const reply = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
const get = (wrapper, id) => wrapper.get(`[data-testid="${id}"]`);
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

enableAutoUnmount(afterEach);
afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  let seq = 0;
  vi.stubGlobal('crypto', {
    randomUUID: () => `12345678-4321-4000-8000-${String(++seq).padStart(12, '0')}`,
  });
  notify.mockClear();
  apiRequest.mockReset();
});

async function openFields(...labels) {
  apiRequest.mockResolvedValueOnce(reply({ base: [], custom: [] }));
  const wrapper = mount(AttachmentFieldsModal, {
    props: { uniqueAttachmentId: 42, attachmentName: 'Автозаявка' },
    global: { stubs: { teleport: true } },
    attachTo: document.body,
  });
  await flushPromises();
  apiRequest.mockClear();
  for (const [index, label] of labels.entries()) {
    await get(wrapper, 'custom-add').trigger('click');
    await get(wrapper, `custom-label-${index}`).setValue(label);
  }
  return wrapper;
}

async function save(wrapper) {
  const button = get(wrapper, 'fields-save');
  expect(button.element.disabled).toBe(false);
  await button.trigger('click');
  await flushPromises();
}

function requests(method) {
  return apiRequest.mock.calls.filter(([, options]) => options?.method === method)
    .map(([path, options]) => {
      expect(options.localServerErrors).toBe(true);
      if (method === 'POST') expect(path).toBe(createPath);
      return { path, body: JSON.parse(options.body) };
    });
}

function expectOpen(wrapper) {
  expect(wrapper.emitted('saved')).toBeUndefined();
  expect(wrapper.emitted('close')).toBeUndefined();
  expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  expect(get(wrapper, 'fields-save').element.disabled).toBe(false);
}

describe('Дополнительные поля вложения при повторном сохранении', () => {
  it.each([1, 2])('при потере ответа №%i повторяет только неподтверждённое создание с прежним ключом', async (lost) => {
    const wrapper = await openFields('Пропуск', 'Пропуск');
    if (lost === 2) apiRequest.mockResolvedValueOnce(reply({ id: 21 }));
    apiRequest.mockRejectedValueOnce(new TypeError('Ответ потерян'));
    await save(wrapper);
    expectOpen(wrapper);
    const first = requests('POST');
    expect(first).toHaveLength(lost);
    apiRequest.mockImplementation(async (_, { method, body }) => (
      method === 'POST' ? reply({ id: 21 + JSON.parse(body).sort_order }) : reply('Сохранено')
    ));
    await save(wrapper);
    const posts = requests('POST');
    expect(posts).toHaveLength(3);
    expect(posts[lost]).toEqual(first[lost - 1]);
    const keys = posts.map(({ body }) => {
      expect(body).toEqual({
        label: 'Пропуск', placeholder: '', sort_order: expect.any(Number), is_required: false,
        create_request_id: expect.stringMatching(uuid),
      });
      return body.create_request_id;
    });
    expect(keys[0]).not.toBe(keys[2]);
    expect(requests('PUT')).toEqual([]);
    expect(wrapper.vm.customFields.map(field => field.id)).toEqual([21, 22]);
    expect(wrapper.emitted('saved')).toHaveLength(1);
  });

  it('при повторе сохраняет возврат базового поля к исходному значению после частичной записи', async () => {
    const wrapper = await openFields('Гараж');
    wrapper.vm.fields = [{ key: 'name', visible: true, required: false, locked: false }];
    apiRequest.mockResolvedValueOnce(reply('Сохранено')).mockRejectedValueOnce(new TypeError('Обрыв'));
    await save(wrapper);
    expectOpen(wrapper);
    wrapper.vm.fields = [];
    apiRequest.mockResolvedValueOnce(reply({ id: 21 })).mockResolvedValueOnce(reply('Сохранено'));
    await save(wrapper);
    expect(requests('PUT')).toHaveLength(2);
    expect(requests('PUT')[1].body).toEqual({ base: [] });
    expect(wrapper.emitted('saved')).toHaveLength(1);
  });

  it('после потери ответа подтверждает прежнее создание и меняет текст только по полученному id', async () => {
    const wrapper = await openFields('Гараж');
    apiRequest.mockRejectedValueOnce(new TypeError('Ответ потерян'));
    await save(wrapper);
    expectOpen(wrapper);
    await get(wrapper, 'custom-label-0').setValue('Номер гаража');
    apiRequest.mockResolvedValueOnce(reply({ id: 56 })).mockResolvedValueOnce(reply('Сохранено'));
    await save(wrapper);
    const [post] = requests('POST');
    expect(post.body.label).toBe('Гараж');
    expect(requests('POST')).toEqual([post, post]);
    expect(requests('PUT')).toEqual([{
      path: '/attachments/custom-fields/56',
      body: { label: 'Номер гаража', placeholder: '', sort_order: 0, is_required: false },
    }]);
    expect(wrapper.emitted('saved')).toHaveLength(1);
  });

  it('при конфликте не заменяет изменённое поле и не отправляет следующую строку', async () => {
    const wrapper = await openFields('Место', 'Сектор');
    apiRequest.mockRejectedValueOnce(new TypeError('Ответ потерян'));
    await save(wrapper);
    notify.mockClear();
    apiRequest.mockResolvedValueOnce(reply({ message: 'Конфликт' }, 409));
    await save(wrapper);
    expectOpen(wrapper);
    const [post] = requests('POST');
    expect(requests('POST')).toEqual([post, post]);
    expect(requests('PUT')).toEqual([]);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', bold: 'Поле изменено или удалено' }));
    expect(get(wrapper, 'custom-label-1').element.value).toBe('Сектор');
  });

  it.each([{}, { id: 0 }, { id: -1 }, { id: 1.5 }])('ответ %j не подтверждает создание и останавливает пакет', async (data) => {
    const wrapper = await openFields('Место', 'Сектор');
    apiRequest.mockResolvedValueOnce(reply(data));
    await save(wrapper);
    expectOpen(wrapper);
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(get(wrapper, 'custom-label-0').element.value).toBe('Место');
  });

  it('сохраняет правку, поступившую во время создания, до следующего нажатия «Сохранить»', async () => {
    const wrapper = await openFields('Гараж');
    let finish;
    apiRequest.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await save(wrapper);
    expect(requests('POST')).toHaveLength(1);
    expect(get(wrapper, 'fields-save').element.disabled).toBe(true);
    // Уже начатый ввод может попасть в модель после блокировки формы.
    wrapper.vm.customFields[0].placeholder = 'Укажите номер';
    finish(reply({ id: 64 }));
    await flushPromises();
    expectOpen(wrapper);
    expect(requests('PUT')).toEqual([]);
    expect(get(wrapper, 'custom-placeholder-0').element.value).toBe('Укажите номер');
    apiRequest.mockResolvedValueOnce(reply('Сохранено'));
    await save(wrapper);
    expect(requests('POST')).toHaveLength(1);
    expect(requests('PUT')).toEqual([{
      path: '/attachments/custom-fields/64',
      body: { label: 'Гараж', placeholder: 'Укажите номер', sort_order: 0, is_required: false },
    }]);
    expect(wrapper.emitted('saved')).toHaveLength(1);
  });
});
