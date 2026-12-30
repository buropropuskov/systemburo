import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import JSZip from 'jszip';
import router from '@/router';
import { useDeletionsStore } from '@/stores/deletions';
import selection from '@/views/applicationsCenter/selection';
import { downloadBlank, saveBlobAs } from '../attachment-templates';
import { downloadSelectionBlanks } from '../applicationSelection';

vi.mock('@/router', () => ({
  default: { push: vi.fn(), currentRoute: { value: { path: '/applications' } } },
}));
vi.mock('../attachment-templates', async importOriginal => ({
  ...await importOriginal(),
  saveBlobAs: vi.fn(),
}));

const request = vi.fn();
const params = { attachment_type_ids: '4,9' };
const path = '/api/applications/export/selection?attachment_type_ids=4%2C9';
const revision = 'a'.repeat(64);
const rows = [11, 12, 13, 14].map(id => ({ application_id: 7, attachment_id: id, has_template: true }));
const chosen = [rows[0], rows[2], rows[3]];
const blank = id => '/api/applications/7/blank?attachment_id=' + id;
const preview = () => Response.json({ success: true, data: { rows, revision } });

function workbook(text) {
  const res = new Response(null, { headers: { 'Content-Disposition': 'attachment; filename="book.xlsx"' } });
  res.blob = async () => new Blob([text]);
  return res;
}

beforeEach(() => {
  setActivePinia(createPinia());
  request.mockReset().mockResolvedValueOnce(preview());
  vi.stubGlobal('fetch', request);
  router.push.mockClear();
  saveBlobAs.mockClear();
});

afterEach(() => {
  const store = useDeletionsStore();
  for (const { id } of store.items) store.dismiss(id);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Отказ при скачивании бланка в Центре заявок', () => {
  it.each([
    ['одного бланка', [rows[2]]],
    ['второго бланка ZIP', chosen],
  ])('после HTTP 500 для %s оставляет выбор и позволяет повторить ту же выгрузку', async (_, selected) => {
    const zip = selected.length > 1;
    const state = { show: true, rows, params, revision, error: '' };
    const vm = { selectionDialog: state, saveSelection: selection.methods.saveSelection };
    const retry = () => zip
      ? selection.methods.selectionBlanks.call(vm, selected)
      : selection.methods.selectionSingle.call(vm, selected[0]);
    if (zip) request.mockResolvedValueOnce(workbook('old'));
    request.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await retry();

    const attempted = zip ? [path, blank(11), blank(13)] : [path, blank(13)];
    expect(request.mock.calls.map(([url]) => url)).toEqual(attempted);
    expect(router.push).not.toHaveBeenCalled();
    expect(saveBlobAs).not.toHaveBeenCalled();
    expect(vm.selectionDialog).toEqual({ show: true, rows, params, revision, error: '', busy: false });
    const notice = { type: 'error', prefix: 'Не удалось загрузить бланк. Повторите выгрузку.' };
    expect(useDeletionsStore().items).toMatchObject([notice]);

    request.mockResolvedValueOnce(preview());
    for (const row of selected) request.mockResolvedValueOnce(workbook(String(row.attachment_id)));
    await retry();
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      ...attempted, path, ...selected.map(row => blank(row.attachment_id)),
    ]);
    expect(saveBlobAs).toHaveBeenCalledOnce();
    expect(useDeletionsStore().items).toMatchObject([notice]);
    const [file, name] = saveBlobAs.mock.calls[0];
    if (zip) {
      expect(name).toMatch(/\.zip$/);
      const archive = await JSZip.loadAsync(file);
      expect(Object.keys(archive.files)).toEqual(['book_7_11.xlsx', 'book_7_13.xlsx', 'book_7_14.xlsx']);
      expect(await archive.file('book_7_11.xlsx').async('string')).toBe('11');
    } else {
      expect(name).toBe('book_7_13.xlsx');
    }
  });

  it('вне выборки оставляет переход на /500', async () => {
    request.mockReset().mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(downloadBlank(7, 11, { withDocuments: true })).rejects.toThrow('500');
    expect(request.mock.calls[0][0]).toBe(blank(11) + '&documents=1');
    expect(router.push).toHaveBeenCalledExactlyOnceWith('/500');
  });

  it.each([
    [401, '/api/refresh-token', '/'],
    [403, null, null],
    [502, null, '/500'],
    [503, '/api/settings/maintenance', '/maintenance'],
  ])('сохраняет штатную обработку HTTP %i', async (status, extra, redirect) => {
    request.mockResolvedValueOnce(new Response(null, { status }));
    if (status === 401) request.mockResolvedValueOnce(new Response(null, { status: 401 }));
    if (status === 503) request.mockResolvedValueOnce(Response.json({ success: true, data: { enabled: true } }));
    await expect(downloadSelectionBlanks(params, revision, [rows[0]])).rejects.toThrow('Обновите список');
    expect(request.mock.calls.map(([url]) => url)).toEqual([path, blank(11), ...(extra ? [extra] : [])]);
    if (redirect) expect(router.push).toHaveBeenCalledExactlyOnceWith(redirect);
    else {
      expect(router.push).not.toHaveBeenCalled();
      expect(useDeletionsStore().items).toMatchObject([{ type: 'error', prefix: 'Недостаточно прав для этого действия.' }]);
    }
    expect(saveBlobAs).not.toHaveBeenCalled();
  });

  it('оставляет отдельный таймаут для запроса бланка при внешнем сигнале', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    request.mockImplementationOnce((_url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const pending = downloadSelectionBlanks(params, revision, [rows[0]], controller.signal).catch(e => e);
    await vi.dynamicImportSettled();
    expect(request.mock.calls[1][0]).toBe(blank(11));
    const transport = request.mock.calls[1][1].signal;
    await vi.advanceTimersByTimeAsync(9999);
    expect(transport.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(transport.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    expect((await pending).name).toBe('AbortError');
    expect(saveBlobAs).not.toHaveBeenCalled();
  });
});
