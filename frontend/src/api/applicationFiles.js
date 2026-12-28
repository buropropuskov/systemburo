import { apiRequest, apiRequestRaw, createExtendedTimeoutSignal } from '@/api/client';
import { createApplicationCommandKey } from '@/services/applicationCommand';

/**
 * Файлы, приложенные к заявке (#1721).
 *
 * Прикрепить файл можно только при подаче, поэтому загрузка идёт до создания
 * заявки: сервер держит файл черновиком, а подача привязывает его к заявке по
 * `file_ids`. Черновик, о котором подача не сказала, сервер уберёт сам.
 */

/**
 * Загрузить файлы к ещё не поданной заявке.
 * @param {File[]} files
 * @param {string} [key] Сохраняется для ручного повтора той же партии.
 * @returns {Promise<Array<{id: number, file_name: string, mime_type: string, file_size: number}>>}
 */
export async function uploadApplicationFiles(files, key = createApplicationCommandKey()) {
  const formData = new FormData();
  formData.append('request_idempotency_key', key);
  files.forEach((file) => formData.append('files', file));

  // headers пустые намеренно: FormData сам проставит boundary в Content-Type.
  const response = await apiRequest('/applications/files', {
    method: 'POST',
    body: formData,
    headers: {},
    signal: createExtendedTimeoutSignal(120000),
  });
  if (!response.ok) {
    const message = response.status === 413
      ? 'Слишком большой объём загрузки. Уменьшите размер файлов'
      : (await response.json().catch(() => null))?.message;
    throw Object.assign(new Error(message || 'Не удалось загрузить файлы'), { status: response.status });
  }
  // client.js уже развернул конверт {success, data}. Ошибка чтения оставляет исход неизвестным.
  return (await response.json()) ?? [];
}

export async function fetchApplicationDraftFiles(page = 1, perPage = 20) {
  const response = await apiRequestRaw(`/applications/files/drafts?page=${page}&per_page=${perPage}`);
  const body = await response.json();
  if (!response.ok || !body?.success) throw new Error(body?.error || 'Не удалось получить файлы-черновики');
  return { ...body.data, meta: body.meta };
}

/**
 * Убрать файл, ещё не привязанный к заявке.
 * @param {number} id
 */
export async function deleteApplicationDraftFile(id) {
  const response = await apiRequest(`/applications/files/${id}`, { method: 'DELETE' });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.message || 'Не удалось убрать файл');
  }
}

/**
 * Список файлов заявки.
 * @param {number} applicationId
 * @returns {Promise<Array<{id: number, file_name: string, mime_type: string, file_size: number}>>}
 */
export async function fetchApplicationFiles(applicationId) {
  const response = await apiRequest(`/applications/${applicationId}/files`);
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload?.message || 'Не удалось получить файлы заявки');
  }
  return payload ?? [];
}

/**
 * Убрать файл, приложенный к заявке.
 * @param {number} applicationId
 * @param {number} fileId
 */
export async function deleteApplicationFile(applicationId, fileId) {
  const response = await apiRequest(`/applications/${applicationId}/files/${fileId}`, {
    method: 'DELETE',
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.message || 'Не удалось убрать файл');
  }
}

/**
 * Скачать файл заявки. Через Blob с явным Bearer: обычная ссылка не несёт
 * заголовок авторизации, а файлы заявки раздаются только под доступом к ней.
 * @param {number} applicationId
 * @param {number} fileId
 * @param {string} fileName
 */
export async function downloadApplicationFile(applicationId, fileId, fileName) {
  const response = await apiRequest(`/applications/${applicationId}/files/${fileId}`);
  if (!response.ok) {
    throw new Error('Не удалось скачать файл');
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName || 'file';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
