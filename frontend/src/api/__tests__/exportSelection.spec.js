import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { exportSelection } from '../applicationSelection';
import { saveBlobAs } from '../attachment-templates';

vi.mock('@/router', () => ({
  default: { push: vi.fn(), currentRoute: { value: { path: '/applications' } } },
}));
vi.mock('../attachment-templates', () => ({ saveBlobAs: vi.fn() }));

const request = vi.fn();
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const rows = [{ attachment_id: 11 }];
const overLimit = 100 * 1024 * 1024 + 1;

function workbook(body, headers = {}) {
  return new Response(body, {
    headers: { 'Content-Type': mime, 'Content-Disposition': 'attachment; filename="items.xlsx"', ...headers },
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  request.mockReset();
  saveBlobAs.mockClear();
  vi.stubGlobal('fetch', request);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Реестр Excel выбранных вложений', () => {
  it('после первого фрагмента прерывает чтение и сохраняет только новую выгрузку', async () => {
    const cancel = vi.fn();
    let onSecondPull;
    const waitingForNextChunk = new Promise(resolve => { onSecondPull = resolve; });
    const pull = vi.fn()
      .mockImplementationOnce(source => source.enqueue(Uint8Array.of(1)))
      .mockImplementationOnce(() => onSecondPull());
    const stream = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    request.mockResolvedValueOnce(workbook(stream))
      .mockResolvedValueOnce(workbook(Uint8Array.of(2, 3)));
    const controller = new AbortController();
    const pending = exportSelection({}, 'v1', rows, false, controller.signal).catch(error => error);
    await waitingForNextChunk;
    expect(stream.locked).toBe(true);
    expect(pull).toHaveBeenCalledTimes(2);

    controller.abort();
    await exportSelection({}, 'v2', [{ attachment_id: 12 }], true, new AbortController().signal);
    expect(cancel).toHaveBeenCalledOnce();
    expect(await pending).toMatchObject({ name: 'AbortError' });
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ attachment_ids: [12], with_stats: true, revision: 'v2' });
    expect(saveBlobAs).toHaveBeenCalledOnce();
    expect(saveBlobAs).toHaveBeenCalledWith(expect.objectContaining({ type: mime, size: 2 }), 'items.xlsx');
  });

  it.each(['TransformStream', 'pipeThrough'])('сохраняет файл без поддержки %s', async missing => {
    const response = workbook(Uint8Array.of(1, 2));
    if (missing === 'TransformStream') vi.stubGlobal('TransformStream', undefined);
    else Object.defineProperty(response.body, 'pipeThrough', { value: undefined });
    request.mockResolvedValueOnce(response);
    await exportSelection({}, 'v1', rows, true, new AbortController().signal);
    expect(saveBlobAs).toHaveBeenCalledWith(expect.objectContaining({ type: mime, size: 2 }), 'items.xlsx');
  });

  it('при превышении лимита в заголовке отменяет поток до чтения', async () => {
    const cancel = vi.fn();
    const pull = vi.fn();
    const stream = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    request.mockResolvedValueOnce(workbook(stream, { 'Content-Length': String(overLimit) }));
    await expect(exportSelection({}, 'v1', rows, true, new AbortController().signal)).rejects.toThrow('100 МиБ');
    expect(cancel).toHaveBeenCalledOnce();
    expect(pull).not.toHaveBeenCalled();
    expect(saveBlobAs).not.toHaveBeenCalled();
  });

  it.each([
    [Uint8Array.of(1), 'text/html'],
    [new Uint8Array(), mime],
  ])('отклоняет ответ с неверным типом или пустым файлом %#', async (body, type) => {
    request.mockResolvedValueOnce(workbook(body, { 'Content-Type': type }));
    await expect(exportSelection({}, 'v1', rows, true, new AbortController().signal)).rejects.toThrow('файл Excel');
    expect(saveBlobAs).not.toHaveBeenCalled();
  });

  it('проверяет фактический размер файла без Content-Length', async () => {
    const response = workbook(null);
    response.blob = async () => ({ type: mime, size: overLimit });
    request.mockResolvedValueOnce(response);
    await expect(exportSelection({}, 'v1', rows, true, new AbortController().signal)).rejects.toThrow('100 МиБ');
    expect(saveBlobAs).not.toHaveBeenCalled();
  });
});
