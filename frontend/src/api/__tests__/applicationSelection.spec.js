import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import JSZip from 'jszip';
import { downloadBlank, saveBlobAs } from '../attachment-templates';
import { listCenterAttachmentTypes, previewSelection, exportSelection, downloadSelectionBlanks } from '../applicationSelection';

vi.mock('@/router', () => ({
  default: { push: vi.fn(), currentRoute: { value: { path: '/applications' } } },
}));
vi.mock('../attachment-templates', async importOriginal => ({
  ...await importOriginal(),
  saveBlobAs: vi.fn(),
}));

const request = vi.fn();
const params = { search: 'А Б', status: 'active' };
const path = '/api/applications/export/selection?search=%D0%90+%D0%91&status=active';
const revision = 'a'.repeat(64);
const first = { application_id: 7, attachment_id: 11, has_template: true };
const second = { application_id: 8, attachment_id: 12, has_template: true };
const rows = [first, second];
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function preview(items = rows, version = revision) {
  return new Response(JSON.stringify({ success: true, data: { rows: items, revision: version } }));
}

function workbook(text, filename = 'name.xlsx') {
  const res = new Response(null, { headers: { 'Content-Disposition': 'attachment; filename="' + filename + '"' } });
  res.blob = async () => new Blob([text], { type: mime });
  return res;
}

beforeEach(() => {
  setActivePinia(createPinia());
  request.mockReset();
  saveBlobAs.mockClear();
  vi.stubGlobal('fetch', request);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Справочник вложений Центра', () => {
  const active = { id: 2, display_name: 'Ввоз', is_active: true };
  const archived = { id: 3, display_name: 'Вывоз', is_active: false };

  it.each([true, false])('отправляет только конкретную вкладку archive=%s и сохраняет признак архивного типа', async archive => {
    const data = [active, archived];
    request.mockResolvedValueOnce(Response.json({ success: true, data }));
    expect(await listCenterAttachmentTypes(archive)).toEqual(data);
    expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/applications/attachment-types?archive=' + archive]);
  });

  it.each([[active, active], [{ id: 5 }], [{ ...active, id: -1 }]].map(data => ({ data })))(
    'отклоняет ответ с недействительными или повторяющимися типами %#',
    async ({ data }) => {
      request.mockResolvedValueOnce(Response.json({ success: true, data }));
      await expect(listCenterAttachmentTypes(false)).rejects.toThrow('Не удалось получить типы вложений');
    },
  );

  it('не использует ответ после отмены запроса', async () => {
    const controller = new AbortController();
    request.mockImplementationOnce(async () => {
      controller.abort();
      return Response.json({ success: true, data: [archived] });
    });
    await expect(listCenterAttachmentTypes(true, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('Выгрузка выбранных вложений', () => {
  it('передаёт одинаковые фильтры, версию и только выбранные идентификаторы', async () => {
    request.mockResolvedValueOnce(preview()).mockResolvedValueOnce(workbook('xlsx', 'items.xlsx'));
    expect(await previewSelection(params)).toEqual({ rows, revision });
    await exportSelection(params, revision, [{ ...second, organization: 'Правка' }], true);
    expect(request.mock.calls.map(([url]) => url)).toEqual([path, path]);
    const options = request.mock.calls[1][1];
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ attachment_ids: [12], with_stats: true, revision });
    expect(saveBlobAs).toHaveBeenCalledWith(expect.any(Blob), 'items.xlsx');
  });

  it('показывает сообщение сервера о конфликте и не сохраняет его как файл', async () => {
    request.mockResolvedValueOnce(new Response(JSON.stringify({
      success: false, error: 'Обновите список вложений.',
    }), { status: 409 }));
    await expect(exportSelection({}, revision, rows, false)).rejects.toThrow('Обновите список вложений.');
    expect(saveBlobAs).not.toHaveBeenCalled();
  });

  it('не сохраняет поздний ответ с реестром после отмены', async () => {
    const controller = new AbortController();
    const response = workbook('xlsx');
    response.blob = async () => {
      controller.abort();
      return new Blob(['xlsx']);
    };
    request.mockResolvedValueOnce(response);
    await expect(exportSelection({}, revision, rows, false, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(saveBlobAs).not.toHaveBeenCalled();
  });
});

describe('Заполненные бланки', () => {
  it('один бланк сохраняет без архива, в актуальной версии и без документов', async () => {
    request.mockResolvedValueOnce(preview()).mockResolvedValueOnce(workbook('one'));
    expect(await downloadSelectionBlanks(params, revision, [first])).toBe(1);
    expect(request.mock.calls.map(([url]) => url)).toEqual([path, '/api/applications/7/blank?attachment_id=11']);
    expect(saveBlobAs).toHaveBeenCalledWith(expect.any(Blob), 'name_7_11.xlsx');
  });

  it('сохраняет обе книги с одинаковыми именами из разных заявок в одном ZIP', async () => {
    request.mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(workbook('one', '../name.xlsx'))
      .mockResolvedValueOnce(workbook('two', '../name.xlsx'));
    expect(await downloadSelectionBlanks(params, revision, rows)).toBe(2);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      path, '/api/applications/7/blank?attachment_id=11', '/api/applications/8/blank?attachment_id=12',
    ]);
    expect(saveBlobAs).toHaveBeenCalledOnce();
    const [archive, name] = saveBlobAs.mock.calls[0];
    expect(name).toMatch(/\.zip$/);
    const zip = await JSZip.loadAsync(archive);
    expect(Object.keys(zip.files)).toEqual(['name_7_11.xlsx', 'name_8_12.xlsx']);
    expect(await zip.file('name_7_11.xlsx').async('string')).toBe('one');
    expect(await zip.file('name_8_12.xlsx').async('string')).toBe('two');
  });

  it.each([
    ['версии', rows, 'b'.repeat(64)],
    ['заявки', [first, { ...second, application_id: 9 }], revision],
    ['состава', [first], revision],
    ['доступности бланка', [first, { ...second, has_template: false }], revision],
  ])('останавливается до первого файла при изменении %s', async (_, fresh, version) => {
    request.mockResolvedValueOnce(preview(fresh, version));
    await expect(downloadSelectionBlanks(params, revision, rows)).rejects.toThrow('Список вложений изменился');
    expect(request).toHaveBeenCalledOnce();
    expect(saveBlobAs).not.toHaveBeenCalled();
  });

  it('отклоняет повторы и смешанный выбор вместо пропуска части файлов', async () => {
    await expect(downloadSelectionBlanks({}, revision, [first, first])).rejects.toThrow();
    await expect(downloadSelectionBlanks({}, revision, [first, { ...second, has_template: false }])).rejects.toThrow('не для всех');
    expect(request).not.toHaveBeenCalled();
    expect(saveBlobAs).not.toHaveBeenCalled();
  });

  it('при отказе второго запроса не выдаёт неполный архив', async () => {
    request.mockResolvedValueOnce(preview()).mockResolvedValueOnce(workbook('one'))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(downloadSelectionBlanks({}, revision, rows)).rejects.toThrow('Не удалось загрузить бланк');
    expect(request).toHaveBeenCalledTimes(3);
    expect(saveBlobAs).not.toHaveBeenCalled();
  });

  it('не сохраняет архив, превышающий лимит в сумме', async () => {
    const large = workbook('two');
    large.blob = async () => ({ size: 100 * 1024 * 1024, type: mime });
    request.mockResolvedValueOnce(preview()).mockResolvedValueOnce(workbook('one')).mockResolvedValueOnce(large);
    await expect(downloadSelectionBlanks({}, revision, rows)).rejects.toThrow('100 МиБ');
    expect(saveBlobAs).not.toHaveBeenCalled();
  });

  it('не сохраняет архив после отмены во время сборки ZIP', async () => {
    const controller = new AbortController();
    request.mockResolvedValueOnce(preview()).mockResolvedValueOnce(workbook('one')).mockResolvedValueOnce(workbook('two'));
    vi.spyOn(JSZip.prototype, 'generateAsync').mockImplementationOnce(async () => {
      controller.abort();
      return new Blob(['zip']);
    });
    await expect(downloadSelectionBlanks({}, revision, rows, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(saveBlobAs).not.toHaveBeenCalled();
  });

  it('отмена во время ожидания после 429 прекращает штатные повторы', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    request.mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '6' } }));
    const pending = downloadSelectionBlanks({}, revision, [first], controller.signal).catch(e => e);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(500);
    expect(request).toHaveBeenCalledTimes(2);
    controller.abort();
    await vi.advanceTimersByTimeAsync(6000);
    expect((await pending).name).toBe('AbortError');
    expect(request).toHaveBeenCalledTimes(2);
    expect(saveBlobAs).not.toHaveBeenCalled();
  });

  it('при отмене во время чтения файла прерывает поток ответа', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const stream = new ReadableStream({ cancel });
    request.mockResolvedValueOnce(new Response(stream));
    const pending = downloadBlank(7, 11, { signal: controller.signal }).catch(e => e);
    await vi.dynamicImportSettled();
    expect(stream.locked).toBe(true);
    controller.abort();
    expect((await pending).name).toBe('AbortError');
    expect(cancel).toHaveBeenCalledOnce();
  });
});
