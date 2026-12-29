import { apiRequest } from './client'

async function requestVersion(id, state, operation, long = false) {
  const { file, sourceId, activate, activeId, form, mappings, separator } = state
  const body = new FormData()
  if (file) body.append('file', file)
  body.append('config', JSON.stringify({
    source_id: file ? 0 : sourceId,
    expected_active_id: activeId,
    activate: Boolean(activate),
    list_start_row: form.listStartRow,
    list_end_row: form.listEndRow,
    max_list_rows: form.maxListRows,
    items_max_list_rows: form.itemsMaxListRows,
    concat_separator: separator,
    mappings: mappings.map(({ field_path, cell_ref, is_list_field }) => ({
      field_path, cell_ref, is_list_field: Boolean(is_list_field),
    })),
  }))
  if (operation === 'preview') body.append('long', String(long))
  const response = await apiRequest(`/attachments/${id}/template/${operation}`, {
    method: 'POST',
    body,
    localServerErrors: state.localServerErrors === true,
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    const error = new Error(data?.message || 'Не удалось обработать бланк')
    error.status = response.status
    throw error
  }
  return response
}

export async function saveTemplateVersion(id, state) {
  const res = await requestVersion(id, state, 'versions')
  const template = await res.json()
  if (!template?.id) throw new Error('Не удалось получить сохранённую версию')
  return template
}

export async function previewTemplateVersion(id, state, long) {
  const res = await requestVersion(id, state, 'preview', long)
  if (!res.headers.get('content-type')?.includes('spreadsheetml')) {
    throw new Error('Не удалось получить пример бланка')
  }
  return res.arrayBuffer()
}
