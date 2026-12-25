import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import ApplicationFilesUpload from '../ApplicationFilesUpload.vue';

const { upload, remove, notify, settings } = vi.hoisted(() => ({
  settings: vi.fn(), upload: vi.fn(), remove: vi.fn(), notify: vi.fn(),
}));
vi.mock('@/api/settings', () => ({ getUploadSettings: settings }));
vi.mock('@/api/applicationFiles', () => ({
  uploadApplicationFiles: upload,
  deleteApplicationDraftFile: remove,
  fetchApplicationDraftFiles: vi.fn(async () => ({
    items: [], usage: { saved_count: 2, reserved_count: 1, saved_bytes: 14, reserved_bytes: 7 },
    limits: { max_count: 50, max_bytes: 209715200 },
  })),
}));
let auth;
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }));

let wrapper;
function open(props = {}) {
  wrapper = mount(ApplicationFilesUpload, { props: {
    modelValue: [], deferUpload: true,
    'onUpdate:modelValue': ids => wrapper.setProps({ modelValue: ids }),
    ...props,
  } });
}
function local(name, size) {
  const file = new File(['payload'], name, { type: 'application/pdf' });
  if (size) Object.defineProperty(file, 'size', { value: size });
  return file;
}
function saved(id, name) {
  return { id, file_name: name, file_size: 7, mime_type: 'application/pdf' };
}
async function pick(...files) {
  const input = wrapper.get('input[type="file"]');
  Object.defineProperty(input.element, 'files', { value: files, configurable: true });
  await input.trigger('change');
  await flushPromises();
}

describe('ApplicationFilesUpload: отправка вместе с заявкой', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth = reactive({ userPayload: { user_id: 7, sid: 'a' }, isImpersonating: false });
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    vi.restoreAllMocks();
  });

  it('выбор и удаление остаются локальными и учитываются в общем лимите', async () => {
    const persist = vi.spyOn(Storage.prototype, 'setItem');
    open({ maxCount: 2 });
    await pick(local('a.pdf'), local('b.pdf'));
    expect(wrapper.text()).toContain('К заявке 2 из 2');
    expect(wrapper.text()).toContain('На сервере 3 из 50');
    expect(wrapper.get('[data-testid="app-files-add"]').element.disabled).toBe(true);
    expect(wrapper.vm.hasPendingFiles()).toBe(true);
    await wrapper.get('.app-files__remove').trigger('click');
    await pick(local('c.pdf'), local('d.pdf'));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(wrapper.emitted('pending-change')).toEqual([[2], [1]]);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    expect(wrapper.text()).toContain('b.pdf');
    expect(wrapper.text()).not.toContain('a.pdf');
    expect(upload).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it('при смене вложения сохраняет в родителе только оставшиеся локальные File', async () => {
    const deferBuffer = reactive({ files: [] });
    const first = local('a.pdf');
    const second = local('b.pdf');
    open({ deferBuffer, modelValue: [5] });
    await pick(first, second);
    expect(deferBuffer.files).toHaveLength(2);
    await wrapper.findAll('.app-files__remove')[1].trigger('click');
    expect(deferBuffer.files).toHaveLength(1);
    expect(deferBuffer.files[0]).toBe(second);
    wrapper.unmount();
    open({ deferBuffer, modelValue: [5] });
    expect(wrapper.emitted('pending-change')).toEqual([[1]]);
    expect(wrapper.text()).toContain('b.pdf');
    expect(wrapper.text()).not.toContain('a.pdf');
    expect(wrapper.vm.hasPendingFiles()).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    await pick(first);
    upload.mockResolvedValueOnce([saved(8, 'b.pdf'), saved(9, 'a.pdf')]);
    await expect(wrapper.vm.uploadPending()).resolves.toEqual([5, 8, 9]);
    expect(upload.mock.calls[0][0][0]).toBe(second);
    expect(upload.mock.calls[0][0][1]).toBe(first);
    expect(deferBuffer.files).toEqual([]);
    wrapper.unmount();
    open({ deferBuffer, modelValue: [5, 8, 9] });
    expect(wrapper.emitted('pending-change')).toEqual([[0]]);
    await expect(wrapper.vm.uploadPending()).resolves.toEqual([5, 8, 9]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it.each(['reset', 'logout', 'switch-between-mounts'])('очищает буфер родителя: %s', async mode => {
    const deferBuffer = { files: [] };
    open({ deferBuffer });
    await pick(local('a.pdf'));
    expect(deferBuffer.files).toHaveLength(1);
    if (mode === 'reset') wrapper.vm.reset();
    if (mode === 'logout') auth.userPayload = null;
    if (mode !== 'switch-between-mounts') expect(deferBuffer.files).toEqual([]);
    wrapper.unmount();
    if (mode === 'switch-between-mounts') auth.userPayload = { user_id: 7, sid: 'another' };
    open({ deferBuffer });
    expect(wrapper.emitted('pending-change')).toEqual([[0]]);
    expect(wrapper.text()).not.toContain('a.pdf');
    expect(wrapper.vm.hasPendingFiles()).toBe(false);
    expect(deferBuffer.files).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
  });


  it('одна загрузка при двойном вызове, повтор подачи сохраняет полученные ID', async () => {
    let finish;
    upload.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    open({ modelValue: [5] });
    const file = local('a.pdf');
    await pick(file);
    await wrapper.setProps({ disabled: true });
    const first = wrapper.vm.uploadPending();
    const second = wrapper.vm.uploadPending();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0][0]).toBe(file);
    auth.userPayload = { ...auth.userPayload, exp: 9999 };
    finish([saved(8, 'a.pdf')]);
    await expect(first).resolves.toEqual([5, 8]);
    await expect(second).resolves.toEqual([5, 8]);
    await expect(wrapper.vm.uploadPending()).resolves.toEqual([5, 8]);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([[5, 8]]);
    expect(wrapper.emitted('pending-change').at(-1)).toEqual([0]);
    expect(wrapper.vm.hasPendingFiles()).toBe(false);
    await wrapper.setProps({ disabled: false });
    await pick(local('b.pdf'));
    upload.mockResolvedValueOnce([saved(9, 'b.pdf')]);
    await expect(wrapper.vm.uploadPending()).resolves.toEqual([5, 8, 9]);
    expect(upload.mock.calls[1][0].map(file => file.name)).toEqual(['b.pdf']);
  });

  it('повтор после отказа следующей партии не загружает первую ещё раз', async () => {
    open();
    const files = Array.from({ length: 5 }, (_, i) => local(`${i}.pdf`, 10 * 1024 * 1024));
    await pick(...files);
    upload.mockResolvedValueOnce(files.slice(0, 4).map((file, i) => saved(i + 1, file.name)))
      .mockRejectedValueOnce(new Error('Нет связи'));
    await expect(wrapper.vm.uploadPending()).rejects.toThrow('Нет связи');
    expect(wrapper.emitted('pending-change').at(-1)).toEqual([1]);
    expect(wrapper.vm.hasPendingFiles()).toBe(true);
    upload.mockResolvedValueOnce([saved(5, '4.pdf')]);
    await expect(wrapper.vm.uploadPending()).resolves.toEqual([1, 2, 3, 4, 5]);
    expect(upload.mock.calls[2][0]).toEqual([files[4]]);
  });

  it('не подтверждает подачу с неполным ответом', async () => {
    open();
    await pick(local('a.pdf'));
    upload.mockResolvedValueOnce([]);
    await expect(wrapper.vm.uploadPending()).rejects.toThrow('Не удалось подтвердить');
    expect(wrapper.vm.hasPendingFiles()).toBe(true);
    wrapper.vm.reset();
    expect(wrapper.vm.hasPendingFiles()).toBe(false);
    await expect(wrapper.vm.uploadPending()).resolves.toEqual([]);
  });

  it.each(['logout', 'switch', 'reset', 'unmount'])('отбрасывает запоздалый ответ после %s', async mode => {
    open();
    await pick(local('a.pdf'));
    let finish;
    upload.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const attempt = wrapper.vm.uploadPending();
    if (mode === 'logout') auth.userPayload = null;
    if (mode === 'switch') auth.userPayload = { user_id: 8, sid: 'b' };
    if (mode === 'reset') wrapper.vm.reset();
    if (mode === 'unmount') { wrapper.unmount(); wrapper = null; }
    finish([saved(7, 'a.pdf')]);
    await expect(attempt).rejects.toThrow('Сеанс или форма изменились');
    if (!wrapper) return;
    await flushPromises();
    expect(wrapper.text()).not.toContain('a.pdf');
    expect(wrapper.emitted('update:modelValue')).toEqual([[[]]]);
    expect(wrapper.vm.hasPendingFiles()).toBe(false);
    if (mode === 'logout') await expect(wrapper.vm.uploadPending()).rejects.toThrow('Сеанс недоступен');
    else await expect(wrapper.vm.uploadPending()).resolves.toEqual([]);
  });

  it('учитывает лимит заявки отдельно от документов и квоты черновиков', async () => {
    settings.mockResolvedValue({ max_file_size: 1, application_files: {
      max_count: 30, max_file_bytes: 10, max_total_bytes: 300, accepted_mime_types: ['application/pdf'],
    } });
    open();
    await flushPromises();
    expect(wrapper.get('input').attributes('accept')).toBe('application/pdf,.pdf');
    await pick(...Array.from({ length: 11 }, () => local('a.pdf', 10)));
    expect(wrapper.text()).toContain('11 из 30');
    await pick(...Array.from({ length: 19 }, () => local('b.pdf', 10)));
    expect(wrapper.text()).toContain('30 из 30');
    await pick(local('c.pdf'));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ bold: expect.stringContaining('(30)') }));
    expect(upload).not.toHaveBeenCalled();
  });

  it('проверяет формат, размер файла и сумму до запроса, допускает Office без MIME', async () => {
    settings.mockResolvedValue({ application_files: {
      max_count: 4, max_file_bytes: 10, max_total_bytes: 13,
      accepted_mime_types: ['application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    } });
    open();
    await flushPromises();
    await pick(new File(['123'], 'a.XLSX'), local('b.pdf', 10));
    expect(wrapper.text()).toContain('2 из 4');
    await pick(new File(['a'], 'c.txt'));
    await pick(local('big.pdf', 11));
    await pick(local('next.pdf', 1));
    expect(notify.mock.calls.map(([v]) => v.bold)).toEqual([
      expect.stringContaining('форматы'), expect.stringContaining('одного файла'), expect.stringContaining('Общий размер'),
    ]);
    expect(upload).not.toHaveBeenCalled();
  });

  it('перед отправкой ждёт запоздалый лимит и оставляет выбор для исправления', async () => {
    let finish;
    settings.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    open();
    await pick(local('a.pdf', 11));
    const attempt = wrapper.vm.uploadPending();
    expect(upload).not.toHaveBeenCalled();
    finish({ application_files: {
      max_count: 30, max_file_bytes: 10, max_total_bytes: 300, accepted_mime_types: ['application/pdf'],
    } });
    await expect(attempt).rejects.toThrow('Размер одного файла');
    expect(wrapper.vm.hasPendingFiles()).toBe(true);
    expect(upload).not.toHaveBeenCalled();
  });
});
