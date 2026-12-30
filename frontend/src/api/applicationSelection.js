import { apiRequest } from './client';
import { downloadBlank, saveBlobAs } from './attachment-templates';
import { parseContentDispositionFilename } from '@/utils/download';
import { exportFilename } from '@/utils/reportDownload';

const CHANGED = 'Список вложений изменился. Обновите список и проверьте выбор.';
const MAX_BYTES = 100 * 1024 * 1024;
const TOO_LARGE = 'Размер выгрузки превышает 100 МиБ. Выберите меньше вложений.';

function selectionUrl(params) {
  const query = new URLSearchParams(params).toString();
  return '/applications/export/selection' + (query ? '?' + query : '');
}

async function selectionRequest(params, signal, options) {
  signal?.throwIfAborted();
  const response = await apiRequest(selectionUrl(params), {
    signal, keepDefaultTimeout: true, localServerErrors: true, ...options,
  });
  signal?.throwIfAborted();
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    signal?.throwIfAborted();
    throw Object.assign(new Error(body?.message || (response.status === 409 ? CHANGED : 'Не удалось загрузить выборку заявок.')), { status: response.status });
  }
  return response;
}

function validId(id) {
  return Number.isSafeInteger(id) && id > 0;
}

export async function listCenterAttachmentTypes(archive, signal) {
  const response = await apiRequest('/applications/attachment-types?archive=' + (archive === true), {
    signal, keepDefaultTimeout: true, localServerErrors: true,
  });
  const types = await response.json();
  signal?.throwIfAborted();
  if (!response.ok || !Array.isArray(types) ||
      types.some(type => !validId(type?.id) || typeof type.is_active !== 'boolean') ||
      new Set(types.map(type => type.id)).size !== types.length) {
    throw new Error('Не удалось получить типы вложений');
  }
  return types;
}

export async function previewSelection(params, signal) {
  const response = await selectionRequest(params, signal);
  const data = await response.json();
  signal?.throwIfAborted();
  if (typeof data?.revision !== 'string' || !data.revision.trim() || !Array.isArray(data.rows) ||
      data.rows.some(row => !validId(row?.application_id) || !validId(row.attachment_id) ||
        typeof row.has_template !== 'boolean') ||
      new Set(data.rows.map(row => row.attachment_id)).size !== data.rows.length) {
    throw new Error('Не удалось проверить список вложений. Обновите список.');
  }
  return { rows: data.rows, revision: data.revision };
}

function selectedIds(rows, revision) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 10000) {
    throw new Error('Выберите от 1 до 10 000 вложений.');
  }
  const ids = rows.map(row => row?.attachment_id);
  if (typeof revision !== 'string' || !revision.trim() ||
      !ids.every(validId) || new Set(ids).size !== ids.length) {
    throw new Error(CHANGED);
  }
  return ids;
}

function checkWorkbook(blob, previousBytes = 0) {
  if (!blob?.size || (blob.type && !/^(application\/(vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|octet-stream|zip))(;|$)/i.test(blob.type))) {
    throw new Error('Не удалось получить файл Excel. Повторите выгрузку.');
  }
  if (previousBytes + blob.size > MAX_BYTES) throw new Error(TOO_LARGE);
}

export async function exportSelection(params, revision, rows, withStats, signal) {
  const response = await selectionRequest(params, signal, {
    method: 'POST',
    body: JSON.stringify({
      attachment_ids: selectedIds(rows, revision),
      with_stats: withStats === true,
      revision,
    }),
  });
  if (Number(response.headers.get('Content-Length')) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error(TOO_LARGE);
  }
  // После получения заголовков транспорт снимает обработчик отмены.
  const blob = signal && typeof TransformStream === 'function' && typeof response.body?.pipeThrough === 'function'
    ? await new Response(response.body.pipeThrough(new TransformStream(), { signal }), { headers: response.headers }).blob()
    : await response.blob();
  signal?.throwIfAborted();
  checkWorkbook(blob);
  const name = parseContentDispositionFilename(response.headers.get('Content-Disposition'), 'Вложения заявок.xlsx');
  saveBlobAs(blob, name);
}

async function checkedBlanks(params, revision, rows, signal) {
  const ids = selectedIds(rows, revision);
  if (rows.some(row => row.has_template !== true)) {
    throw new Error('Бланки доступны не для всех выбранных вложений. Проверьте выбор.');
  }
  // Пока идёт сверка, пользователь может изменить выбор в открытой форме.
  const applications = rows.map(row => row.application_id);
  const current = await previewSelection(params, signal);
  if (revision !== current.revision) throw Object.assign(new Error(CHANGED), { status: 409 });
  const byId = new Map(current.rows.map(row => [row.attachment_id, row]));
  return ids.map((id, index) => {
    const row = byId.get(id);
    if (!row?.has_template || row.application_id !== applications[index]) throw new Error(CHANGED);
    return row;
  });
}

export async function downloadSelectionBlanks(params, revision, rows, signal) {
  signal?.throwIfAborted();
  const selection = await checkedBlanks(params, revision, rows, signal);
  const zip = selection.length > 1 ? new (await import('jszip')).default() : null;
  let bytes = 0;
  for (const { application_id: appId, attachment_id: id } of selection) {
    signal?.throwIfAborted();
    let file;
    try {
      file = await downloadBlank(appId, id, { withDocuments: false, signal, handle500Locally: true });
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.name === 'AbortError') throw error;
      if (error?.status === 500) throw new Error('Не удалось загрузить бланк. Повторите выгрузку.', { cause: error });
      throw new Error('Не удалось загрузить бланк. Обновите список и повторите выгрузку.', { cause: error });
    }
    signal?.throwIfAborted();
    checkWorkbook(file.blob, bytes);
    bytes += file.blob.size;
    const base = file.filename?.replace(/\.xlsx$/i, '') || 'Бланк';
    const name = exportFilename([base], `${appId}_${id}`, 'xlsx');
    if (!zip) {
      saveBlobAs(file.blob, name);
      return 1;
    }
    zip.file(name, file.blob);
  }
  const archive = await zip.generateAsync({ type: 'blob' });
  signal?.throwIfAborted();
  if (archive.size > MAX_BYTES) throw new Error(TOO_LARGE);
  saveBlobAs(archive, 'Бланки заявок.zip');
  return selection.length;
}
