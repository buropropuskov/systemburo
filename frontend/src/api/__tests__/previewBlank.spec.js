import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { previewBlank } from '../attachment-templates';

vi.mock('@/router', () => ({
  default: { push: vi.fn(), currentRoute: { value: { path: '/available-attachments' } } },
}));

describe('Загрузка бланка для просмотра', () => {
  let request;
  beforeEach(() => {
    setActivePinia(createPinia());
    request = vi.fn();
    vi.stubGlobal('fetch', request);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function waitForAbort(_url, { signal }) {
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  }

  it('прерывает ожидание ответа при закрытии просмотра', async () => {
    request.mockImplementation(waitForAbort);
    const controller = new AbortController();
    const pending = previewBlank(42, 1, { signal: controller.signal }).catch(e => e);
    await vi.dynamicImportSettled();
    expect(request).toHaveBeenCalledOnce();
    controller.abort();
    expect(request.mock.calls[0][1].signal.aborted).toBe(true);
    expect((await pending).name).toBe('AbortError');
  });

  it('оставляет штатный таймаут на отдельную попытку', async () => {
    request.mockImplementation(waitForAbort);
    const controller = new AbortController();
    const pending = previewBlank(42, 1, { signal: controller.signal }).catch(e => e);
    await vi.dynamicImportSettled();
    const transportSignal = request.mock.calls[0][1].signal;
    await vi.advanceTimersByTimeAsync(9999);
    expect(transportSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(transportSignal.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    expect((await pending).name).toBe('AbortError');
  });

  it('после закрытия не повторяет запрос, получивший 429', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '6' } }))
      .mockResolvedValue(new Response(Uint8Array.of(3)));
    const controller = new AbortController();
    const pending = previewBlank(42, 1, { signal: controller.signal }).catch(e => e);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(500);
    expect(request).toHaveBeenCalledOnce();
    controller.abort();
    await vi.advanceTimersByTimeAsync(6000);
    expect(request).toHaveBeenCalledOnce();
    expect(await pending).toBe(controller.signal.reason);
  });

  it('закрытие после первого фрагмента файла прерывает ожидание следующего', async () => {
    const cancel = vi.fn();
    const pull = vi.fn().mockImplementationOnce(source => source.enqueue(Uint8Array.of(3, 5)));
    const stream = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    request.mockResolvedValue(new Response(stream));
    const controller = new AbortController();
    const pending = previewBlank(42, 1, { signal: controller.signal }).catch(e => e);
    await vi.dynamicImportSettled();
    expect(stream.locked).toBe(true);
    expect(pull).toHaveBeenCalledTimes(2);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1);
    expect(cancel).toHaveBeenCalledOnce();
    expect(pull).toHaveBeenCalledTimes(2);
    expect((await pending).name).toBe('AbortError');
  });

  it.each(['TransformStream', 'pipeThrough'])('читает файл без поддержки %s', async missing => {
    const response = new Response(Uint8Array.of(3, 5));
    if (missing === 'TransformStream') vi.stubGlobal('TransformStream', undefined);
    else Object.defineProperty(response.body, 'pipeThrough', { value: undefined });
    request.mockResolvedValue(response);
    const buffer = await previewBlank(42, 1, { signal: new AbortController().signal });
    expect(new Uint8Array(buffer)).toEqual(Uint8Array.of(3, 5));
    expect(request).toHaveBeenCalledOnce();
  });

  it('в открытом окне сохраняет повтор, режим документов и байты файла', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '6' } }))
      .mockResolvedValue(new Response(Uint8Array.of(3, 5)));
    const controller = new AbortController();
    const pending = previewBlank(42, 1, { signal: controller.signal, withDocuments: true });
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(5999);
    expect(request).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('/api/applications/42/blank?attachment_id=1&documents=1'));
    expect(new Uint8Array(await pending)).toEqual(Uint8Array.of(3, 5));
  });
});
