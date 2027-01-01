import { apiRequest } from './client';
import { parseContentDispositionFilename } from '@/utils/download';

/**
 * API клиент Excel-бланков и кастомных полей вложений (#183).
 */

// --- Templates ---

export async function getTemplate(uniqueAttachmentID) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/template`);
  return res.json();
}

export async function listTemplates(uniqueAttachmentID, { localServerErrors = false } = {}) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/templates`, { localServerErrors });
  if (localServerErrors && !res.ok) throw new Error('Не удалось обновить версии');
  return res.json();
}

function expectedVersion(activeId) {
  return activeId == null ? '' : `?expected_active_id=${activeId}`;
}

export async function setActiveTemplate(uniqueAttachmentID, templateID, activeId) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/template/${templateID}/activate${expectedVersion(activeId)}`, {
    method: 'PUT',
  });
  return res.json();
}

export async function deactivateAllTemplates(uniqueAttachmentID, activeId) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/template/deactivate${expectedVersion(activeId)}`, {
    method: 'PUT',
  });
  return res.json();
}

export async function deleteTemplateByID(uniqueAttachmentID, templateID, activeId) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/template/${templateID}${expectedVersion(activeId)}`, {
    method: 'DELETE',
  });
  return res.json();
}

export async function getTemplateFileByID(uniqueAttachmentID, templateID) {
  const { apiRequestRaw } = await import('./client');
  const res = await apiRequestRaw(`/attachments/${uniqueAttachmentID}/template/${templateID}/file`);
  if (!res.ok) throw new Error(`Failed to get template file: ${res.status}`);
  return res.arrayBuffer();
}

export async function uploadTemplate(uniqueAttachmentID, file, { listStartRow, listEndRow, maxListRows = 0 }) {
  const form = new FormData();
  form.append('file', file);
  form.append('list_start_row', String(listStartRow));
  form.append('list_end_row', String(listEndRow));
  if (maxListRows) form.append('max_list_rows', String(maxListRows));

  // FormData -> client.js не ставит Content-Type (см. isFormData в doFetch).
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/template`, {
    method: 'POST',
    body: form,
  });
  return res.json();
}

export async function updateMappings(uniqueAttachmentID, mappings, concatSeparator) {
  const body = { mappings };
  if (concatSeparator !== undefined) body.concat_separator = concatSeparator;
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/template/mappings`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
  return res.json();
}

/**
 * Изменить границы строк списка у активного шаблона без перезагрузки файла.
 * @param {number} uniqueAttachmentID
 * @param {{ listStartRow: number, listEndRow: number, maxListRows?: number }} params
 */
export async function updateTemplateParams(uniqueAttachmentID, {
  listStartRow, listEndRow, maxListRows = 0, itemsMaxListRows = 0,
}) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/template/params`, {
    method: 'PUT',
    body: JSON.stringify({
      list_start_row: listStartRow,
      list_end_row: listEndRow,
      max_list_rows: maxListRows,
      items_max_list_rows: itemsMaxListRows,
    }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.message || 'Не удалось сохранить параметры списка');
  }
  return res.json();
}

/**
 * Шаблоны, с которых можно перенести привязки (все настроенные бланки системы).
 * @returns {Promise<Array<{ template_id: number, unique_attachment_id: number,
 *   attachment_name: string, attachment_type: string, original_file_name: string,
 *   mappings_count: number, is_active: boolean }>>}
 */
export async function listTemplateSources() {
  const res = await apiRequest('/attachments/template-sources');
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.message || 'Не удалось получить список шаблонов');
  }
  return res.json();
}

/**
 * Перенести привязки с другого шаблона в активный шаблон вложения.
 * @param {number} uniqueAttachmentID
 * @param {{ sourceTemplateID: number, replace?: boolean, copyParams?: boolean }} params
 * @returns {Promise<{ copied: number, skipped_foreign_list: number, skipped_custom: number,
 *   remapped_custom: number, skipped_duplicates: number, params_copied: boolean }>}
 */
export async function copyMappings(uniqueAttachmentID, { sourceTemplateID, replace = true, copyParams = false }) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/template/copy-mappings`, {
    method: 'POST',
    body: JSON.stringify({
      source_template_id: sourceTemplateID,
      replace,
      copy_params: copyParams,
    }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.message || 'Не удалось перенести привязки');
  }
  return res.json();
}

export async function deleteTemplate(uniqueAttachmentID) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/template`, {
    method: 'DELETE',
  });
  return res.json();
}

export async function getTemplateFields(uniqueAttachmentID) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/template-fields`);
  return res.json();
}

// --- Field Config (базовые поля: видимость/обязательность) ---

/**
 * Настройка полей вложения: базовые поля реестра типа (смерженные с оверрайдами)
 * и кастомные поля. Единый источник для админ-модалки и формы подачи (#529).
 * @returns {Promise<{ base: Array, custom: Array }>}
 */
export async function getFieldConfig(uniqueAttachmentID) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/field-config`);
  const data = await res.json();
  // Формы запоминают даже пустую настройку. Отказ или неполный ответ
  // должен оставить возможность повторить запрос при выборе вложения.
  if (!res.ok || !Array.isArray(data?.base) || !Array.isArray(data?.custom)) {
    throw new Error('Не удалось загрузить настройки полей вложения');
  }
  return data;
}

// Сохранение может завершиться частично. При сбое оставляем открытым редактор
// с введёнными данными и ключом ещё не подтверждённого создания.
async function writeFields(path, options) {
  const res = await apiRequest(path, { ...options, localServerErrors: true });
  if (!res.ok) {
    const error = new Error('Не удалось сохранить настройки полей');
    error.status = res.status;
    throw error;
  }
  return res.json();
}

/**
 * Сохранить оверрайды видимости/обязательности базовых полей (bulk-upsert).
 * Залоченные поля (дата/время) бэк игнорирует.
 * @param {number} uniqueAttachmentID
 * @param {Array<{ key: string, visible: boolean, required: boolean }>} base
 */
export async function saveFieldConfig(uniqueAttachmentID, base) {
  return writeFields(`/attachments/${uniqueAttachmentID}/field-config`, {
    method: 'PUT',
    body: JSON.stringify({ base }),
  });
}

// --- Custom Fields ---

export async function listCustomFields(uniqueAttachmentID) {
  const res = await apiRequest(`/attachments/${uniqueAttachmentID}/custom-fields`);
  return res.json();
}

export async function createCustomField(uniqueAttachmentID, {
  label, placeholder = '', sortOrder = 0, isRequired = false, createRequestId,
}) {
  return writeFields(`/attachments/${uniqueAttachmentID}/custom-fields`, {
    method: 'POST',
    body: JSON.stringify({
      create_request_id: createRequestId,
      label, placeholder, sort_order: sortOrder, is_required: isRequired,
    }),
  });
}

export async function updateCustomField(fieldID, {
  label, placeholder = '', sortOrder = 0, isRequired = false,
}) {
  return writeFields(`/attachments/custom-fields/${fieldID}`, {
    method: 'PUT',
    body: JSON.stringify({
      label, placeholder, sort_order: sortOrder, is_required: isRequired,
    }),
  });
}

export async function deleteCustomField(fieldID) {
  return writeFields(`/attachments/custom-fields/${fieldID}`, {
    method: 'DELETE',
  });
}

// --- Template File (preview) ---

export async function getTemplateFile(uniqueAttachmentID) {
  const { apiRequestRaw } = await import('./client');
  const res = await apiRequestRaw(`/attachments/${uniqueAttachmentID}/template/file`);
  if (!res.ok) {
    throw new Error(`Failed to get template file: ${res.status}`);
  }
  return res.arrayBuffer();
}

// --- Download ---

/**
 * Скачать заполненный бланк для одного вложения заявки.
 * Возвращает Blob, который нужно сохранить через createObjectURL + link.click().
 * @param {number} applicationID
 * @param {number} attachmentID
 * @param {{withDocuments?: boolean, signal?: AbortSignal, handle500Locally?: boolean}} [options] withDocuments - подставить документы
 *   участников (паспорт, патент, иное разрешение). Решение всё равно перепроверяет
 *   сервер по правам detail.documents и detail.documents.export: без них бланк
 *   приходит с прочерками. handle500Locally оставляет обработку HTTP 500 вызывающему окну.
 *
 * Источник (сохранённый файл архива против генерации заново) в интерфейсе не
 * выбирается: заявителю разница непонятна, а бланк собирается заново всегда.
 * Сохранённые копии забирают из раздела «Файловый архив», у сервера параметр
 * source остался.
 */
export async function downloadBlank(applicationID, attachmentID, { withDocuments, signal, handle500Locally = false } = {}) {
  const { apiRequestRaw } = await import('./client');
  let url = `/applications/${applicationID}/blank?attachment_id=${attachmentID}`;
  if (withDocuments) url += '&documents=1';
  const res = await apiRequestRaw(url, {
    signal, keepDefaultTimeout: true, localServerErrors: handle500Locally ? [500] : false,
  });
  signal?.throwIfAborted();
  if (!res.ok) {
    const error = new Error(`Failed to download blank: ${res.status}`);
    if (handle500Locally) error.status = res.status;
    throw error;
  }
  // После получения заголовков транспорт снимает обработчик отмены.
  const blob = signal && typeof TransformStream === 'function' && typeof res.body?.pipeThrough === 'function'
    ? await new Response(res.body.pipeThrough(new TransformStream(), { signal }), { headers: res.headers }).blob()
    : await res.blob();
  signal?.throwIfAborted();
  const cd = res.headers.get('Content-Disposition') || '';
  const filename = parseContentDispositionFilename(cd, `blank_${applicationID}_${attachmentID}.xlsx`);
  return { blob, filename };
}

/**
 * Загрузить заполненный бланк вложения как ArrayBuffer для предпросмотра в XlsxViewer (#706 S4).
 * Тот же эндпоинт, что downloadBlank, но без сохранения в файл - буфер парсит exceljs во вьювере.
 * @param {number} applicationID
 * @param {number} attachmentID
 * @param {object} [options]
 * @param {boolean} [options.withDocuments] Показать документы участников при наличии прав.
 * @param {AbortSignal} [options.signal] Отмена при закрытии просмотра.
 * @returns {Promise<ArrayBuffer>}
 */
export async function previewBlank(applicationID, attachmentID, { withDocuments, signal } = {}) {
  const { apiRequestRaw } = await import('./client');
  const docs = withDocuments ? '&documents=1' : '';
  const res = await apiRequestRaw(`/applications/${applicationID}/blank?attachment_id=${attachmentID}${docs}`, {
    signal, keepDefaultTimeout: true,
  });
  if (!res.ok) {
    throw new Error(`Failed to preview blank: ${res.status}`);
  }
  // После получения заголовков транспорт снимает внешний обработчик отмены.
  // Передаём тот же сигнал потоку, чтобы закрытие прервало и чтение файла.
  if (!signal || typeof TransformStream !== 'function' || typeof res.body?.pipeThrough !== 'function') {
    return res.arrayBuffer();
  }
  const body = res.body.pipeThrough(new TransformStream(), { signal });
  return new Response(body).arrayBuffer();
}

/**
 * Триггерит сохранение Blob под filename на стороне браузера.
 */
export function saveBlobAs(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 100);
}
