import { apiRequest } from './client'
import { useDeletionsStore } from '@/stores/deletions'

// Только одиночная привязка организации. На 500 карточка сама сверяет выбор.
// Остальные ответы, включая проверку техработ при 503, обрабатываются как прежде.
export async function putBindingSelection({ endpoint, organization, body, current, apply, label }) {
  const response = await apiRequest(endpoint, {
    method: 'PUT',
    body: JSON.stringify(body),
    localServerErrors: organization ? [500] : false,
  })
  if (!organization || response.status !== 500) return response

  if (!current()) return null
  let message = 'Повторите попытку позже.'
  try {
    const check = await apiRequest(endpoint, { localServerErrors: [500] })
    const rows = check.ok && await check.json()
    if (!Array.isArray(rows)) throw new Error('Не удалось сверить привязки')
    if (current()) apply(rows)
  } catch {
    // Не подменяем прежние значения пустым списком, если сверка не удалась.
    message = 'Не удалось проверить сохранённые данные. Обновите карточку.'
  }
  if (!current()) return null
  useDeletionsStore().notify({ prefix: 'Не удалось сохранить ' + label + '. ', bold: message, type: 'error' })
  return null
}
