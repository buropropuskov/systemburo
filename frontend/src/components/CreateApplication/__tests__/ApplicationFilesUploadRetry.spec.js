import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { apiRequest } from '@/api/client';
import { uploadApplicationFiles } from '@/api/applicationFiles';
import ApplicationFilesUpload from '../ApplicationFilesUpload.vue';

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn(),
  apiRequestRaw: async () => ({ ok: false, json: async () => ({}) }),
  createExtendedTimeoutSignal: () => undefined,
}));
vi.mock('@/api/settings', () => ({ getUploadSettings: async () => ({}) }));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }));
vi.mock('@/utils/serverTime', () => ({ serverNow: () => new Date(1790000000000) }));

let auth, buffer, wrapper;
const file = (name = 'a.pdf') => new File(['same'], name, { type: 'application/pdf', lastModified: 1 });
const success = (...ids) => Response.json(ids.map(id => ({ id })));
function open(owner = buffer, ids = []) {
  wrapper?.unmount();
  wrapper = mount(ApplicationFilesUpload, { props: {
    modelValue: ids, deferUpload: true, deferBuffer: owner,
    'onUpdate:modelValue': value => wrapper.setProps({ modelValue: value }),
  } });
}
async function pick(...files) {
  const input = wrapper.get('input[type="file"]');
  Object.defineProperty(input.element, 'files', { value: files, configurable: true });
  await input.trigger('change');
  await flushPromises();
}
const send = () => wrapper.vm.uploadPending();
const remove = index => wrapper.findAll('.app-files__remove')[index].trigger('click');
function batch(i, ...files) {
  const [path, { body, headers }] = apiRequest.mock.calls[i];
  expect(path).toBe('/applications/files');
  expect(headers).toEqual({});
  expect(body.getAll('files')).toHaveLength(files.length);
  files.forEach((f, index) => expect(body.getAll('files')[index]).toBe(f));
  const keys = body.getAll('request_idempotency_key');
  expect(keys).toEqual([expect.stringMatching(/^v1\.1790000000000\.[0-9a-f]{32}$/)]);
  return keys[0];
}

beforeEach(() => {
  auth = reactive({ userPayload: { user_id: 7, sid: 'a' }, isImpersonating: false });
  buffer = reactive({ files: [] });
  apiRequest.mockReset();
  let nonce = 0;
  vi.stubGlobal('crypto', { getRandomValues: bytes => bytes.fill(++nonce) });
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Ключ загрузки файлов заявки', () => {
  it('прямые загрузки одного файла без переданного ключа являются разными операциями', async () => {
    const a = file();
    apiRequest.mockResolvedValueOnce(success(1)).mockResolvedValueOnce(success(2));
    await uploadApplicationFiles([a]);
    await uploadApplicationFiles([a]);
    expect(batch(1, a)).not.toBe(batch(0, a));
  });

  it.each(['обрыв', 'обрезанный JSON', 'неполный список', 'повтор ID', 409, 503])(
    'повторяет только исходную партию после сбоя %s, даже при перемонтаже и добавлении файла', async fault => {
      const storage = vi.spyOn(Storage.prototype, 'setItem');
      const a = file(), b = file(), c = file();
      open();
      await pick(a, b);
      if (fault === 'обрыв') apiRequest.mockRejectedValueOnce(new TypeError('Нет ответа'));
      else if (fault === 'обрезанный JSON') apiRequest.mockResolvedValueOnce(new Response('[{'));
      else if (fault === 'неполный список') apiRequest.mockResolvedValueOnce(success(1));
      else if (fault === 'повтор ID') apiRequest.mockResolvedValueOnce(success(1, 1));
      else apiRequest.mockResolvedValueOnce(Response.json({ message: 'Отказ' }, { status: fault }));

      await expect(send()).rejects.toThrow();
      expect(apiRequest).toHaveBeenCalledTimes(1);
      expect(buffer.files[0]).toBe(a);
      expect(buffer.files[1]).toBe(b);
      expect(wrapper.emitted('update:modelValue')).toBeUndefined();
      auth.userPayload = { ...auth.userPayload, exp: 9999 };
      open();
      await pick(c);
      expect(apiRequest).toHaveBeenCalledTimes(1);
      apiRequest.mockResolvedValueOnce(success(1, 2)).mockResolvedValueOnce(success(3));
      await expect(Promise.all([send(), send()])).resolves.toEqual([[1, 2, 3], [1, 2, 3]]);
      expect(batch(1, a, b)).toBe(batch(0, a, b));
      expect(batch(2, c)).not.toBe(batch(0, a, b));
      expect(apiRequest).toHaveBeenCalledTimes(3);
      expect(buffer.files).toEqual([]);
      expect(storage).not.toHaveBeenCalled();
    },
  );

  it('не повторяет подтверждённую партию и не присоединяет новые файлы к неподтверждённой', async () => {
    const [a, b, c] = [file(), file(), file()];
    Object.defineProperty(a, 'size', { value: 40 * 1024 * 1024 });
    open();
    await pick(a, b);
    apiRequest.mockResolvedValueOnce(success(10)).mockRejectedValueOnce(new TypeError('Нет ответа'));
    await expect(send()).rejects.toThrow();
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([[10]]);
    open(buffer, [10]);
    await pick(c);
    apiRequest.mockResolvedValueOnce(success(11)).mockResolvedValueOnce(success(12));
    await expect(send()).resolves.toEqual([10, 11, 12]);
    expect(batch(2, b)).toBe(batch(1, b));
    expect(new Set([batch(0, a), batch(1, b), batch(3, c)]).size).toBe(3);
  });

  it('при частичном удалении не отправляет убранное и не создаёт дубликат остатка', async () => {
    const a = file(), b = file(), c = file();
    open();
    await pick(a, b);
    apiRequest.mockRejectedValueOnce(new TypeError('Нет ответа'));
    await expect(send()).rejects.toThrow();
    await pick(c);
    await remove(0);
    open();
    await expect(send()).rejects.toThrow('файлы-черновики');
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(buffer.files[0]).toBe(b);
    await remove(0);
    await pick(a);
    apiRequest.mockResolvedValueOnce(success(7, 8));
    await expect(send()).resolves.toEqual([7, 8]);
    expect(batch(1, c, a)).not.toBe(batch(0, a, b));
  });

  it('поздний отказ и ошибка повтора не отменяют неопределённый исход первого запроса', async () => {
    const a = file(), b = file();
    open();
    await pick(a);
    let finish;
    apiRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = send();
    open();
    await pick(b);
    apiRequest.mockResolvedValueOnce(Response.json({ message: 'Отказ' }, { status: 400 }));
    await expect(send()).rejects.toThrow('Отказ');
    finish(Response.json({ message: 'Отказ' }, { status: 400 }));
    await expect(first).rejects.toThrow('Сеанс или форма изменились');
    await remove(1);
    apiRequest.mockResolvedValueOnce(success(7));
    await expect(send()).resolves.toEqual([7]);
    expect(batch(1, a)).toBe(batch(0, a));
    expect(batch(2, a)).toBe(batch(0, a));
  });

  it.each([400, 413, 415, 422])('после явного отказа %s допускает исправление состава', async status => {
    const a = file(), b = file();
    open();
    await pick(a, b);
    apiRequest.mockResolvedValueOnce(Response.json({ message: 'Отказ' }, { status }));
    await expect(send()).rejects.toThrow();
    await remove(0);
    apiRequest.mockResolvedValueOnce(success(10));
    await expect(send()).resolves.toEqual([10]);
    expect(batch(1, b)).not.toBe(batch(0, a, b));
  });

  it.each(['session', 'reset', 'form', 'reselect', 'success'])('не переносит ключ в новую операцию после %s', async mode => {
    const a = file();
    open();
    await pick(a);
    if (mode === 'success') {
      apiRequest.mockResolvedValueOnce(success(1));
      await send();
    } else {
      apiRequest.mockRejectedValueOnce(new TypeError('Нет ответа'));
      await expect(send()).rejects.toThrow();
      if (mode === 'session') auth.userPayload = { user_id: 8, sid: 'b' };
      if (mode === 'reset') wrapper.vm.reset();
      if (mode === 'form') open(reactive({ files: [] }));
      if (mode === 'reselect') await remove(0);
    }
    await pick(a);
    apiRequest.mockResolvedValueOnce(success(2));
    await expect(send()).resolves.toEqual(mode === 'success' ? [1, 2] : [2]);
    expect(batch(1, a)).not.toBe(batch(0, a));
  });
});
