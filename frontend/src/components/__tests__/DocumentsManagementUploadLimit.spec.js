import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { getUploadSettings } from '@/api/settings';
import { replaceDocumentFile, uploadDocument } from '@/api/documents';
import DocumentsManagement from '../DocumentsManagement.vue';

const notify = vi.hoisted(() => vi.fn());
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }));
vi.mock('@/api/settings', () => ({ getUploadSettings: vi.fn() }));
vi.mock('@/api/documents', () => ({
  listDocumentGroups: async () => [],
  listDocuments: async () => [{ id: 7, title: 'Документ' }, { id: 8, title: 'Другой документ' }],
  uploadDocument: vi.fn(),
  replaceDocumentFile: vi.fn(),
}));

const limit = 2 * 1024 * 1024;
const file = (size) => ({ name: 'Форма.pdf', size });

describe('Документы — действующий лимит файла', () => {
  let w;
  beforeEach(async () => {
    vi.resetAllMocks();
    w = shallowMount(DocumentsManagement, {
      global: {
        stubs: {
          BaseModal: { props: ['show'], template: '<div v-if="show"><slot /><slot name="actions" /></div>' },
        },
      },
    });
    await flushPromises();
  });
  afterEach(() => w.unmount());

  it('проверяет всю очередь после загрузки настроек и допускает файл ровно на границе', async () => {
    let resolve;
    getUploadSettings.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    await w.get('[aria-label="Загрузить документы"]').trigger('click');
    const valid = file(limit);
    w.vm.onDropFiles({ dataTransfer: { files: [valid, file(limit + 1)] } });
    await w.vm.submitUpload();
    expect(uploadDocument).not.toHaveBeenCalled();
    resolve({ max_file_size: limit });
    await flushPromises();
    expect(w.get('.dropzone-hint').text()).toContain('до 2.0 МБ');
    expect(w.get('.form-error').text()).toContain('Форма.pdf');
    await w.vm.submitUpload();
    expect(uploadDocument).not.toHaveBeenCalled();
    w.vm.removeFromQueue(1);
    await w.vm.submitUpload();
    expect(uploadDocument).toHaveBeenCalledTimes(1);
    expect(uploadDocument).toHaveBeenCalledWith(valid, expect.any(Object));
  });

  it('при сбое повторного открытия не показывает старый лимит и оставляет проверку серверу', async () => {
    getUploadSettings.mockResolvedValueOnce({ max_file_size: limit }).mockRejectedValueOnce(new Error());
    await w.vm.openUploadModal();
    w.vm.closeUploadModal();
    await w.vm.openUploadModal();
    await flushPromises();
    expect(w.get('.dropzone-hint').text()).not.toContain('МБ');
    w.vm.onSelectFiles({ target: { files: [file(limit + 1)] } });
    await w.vm.submitUpload();
    expect(uploadDocument).toHaveBeenCalledTimes(1);
  });

  it('заново получает лимит для каждой замены и очищает поле после отказа', async () => {
    getUploadSettings.mockResolvedValueOnce({ max_file_size: limit }).mockResolvedValueOnce({ max_file_size: 2 * limit });
    await w.get('.docs-row').trigger('click');
    const input = { files: [file(limit + 1)], value: 'Форма.pdf' };
    await w.vm.onReplaceFile({ target: input });
    expect(replaceDocumentFile).not.toHaveBeenCalled();
    expect(input.value).toBe('');
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', prefix: expect.stringContaining('2.0 МБ') }));
    await w.vm.onReplaceFile({ target: input });
    expect(replaceDocumentFile).toHaveBeenCalledWith(7, input.files[0]);
  });

  it('при смене документа во время запроса не заменяет файл чужой карточки', async () => {
    getUploadSettings.mockResolvedValueOnce({ max_file_size: limit });
    w.vm.selectDoc(w.vm.documents[0]);
    const pending = w.vm.onReplaceFile({ target: { files: [file(limit)] } });
    w.vm.selectDoc(w.vm.documents[1]);
    await pending;
    expect(replaceDocumentFile).not.toHaveBeenCalled();
  });

  it('повторяет только неподтверждённую часть очереди', async () => {
    getUploadSettings.mockResolvedValue({ max_file_size: limit });
    await w.get('[aria-label="Загрузить документы"]').trigger('click');
    await flushPromises();
    const first = file(10);
    const second = file(20);
    w.vm.onDropFiles({ dataTransfer: { files: [first, second] } });
    uploadDocument.mockResolvedValueOnce({ id: 1 }).mockRejectedValueOnce(new Error('Ошибка загрузки'));
    await w.vm.submitUpload();
    expect(w.vm.uploadQueue).toHaveLength(1);
    await w.vm.submitUpload();
    expect(uploadDocument.mock.calls.map(([f]) => f.size)).toEqual([10, 20, 20]);
  });
});
