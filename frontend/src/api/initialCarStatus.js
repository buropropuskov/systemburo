import { useAuthStore } from '@/stores/auth'
import { sessionBlocked } from '@/utils/sessionSync'
import { apiRequest } from './client'
import { requestIdentity } from './refreshIdentity'

export async function readCarStatus(options = {}) {
  const response = await apiRequest('/cars/history/current-status', options)
  if (!response.ok) return null
  const statuses = await response.json()
  return Array.isArray(statuses) ? statuses : null
}

// Один экземпляр на открытие поста. Второй таблице доступен только выполняющийся
// запрос, чтобы поздний запуск не получил снимок до последней отметки проезда.
export function createInitialCarStatus(signal) {
  const auth = useAuthStore()
  const owner = requestIdentity(auth)
  const current = () => !signal?.aborted && !sessionBlocked() && owner === requestIdentity(auth)
  let pending

  return async function getCarStatus() {
    if (!current()) return null
    if (!pending) {
      pending = readCarStatus({ signal, keepDefaultTimeout: true })
        .catch(error => {
          if (current()) console.error('Ошибка при загрузке статусов въезда/выезда:', error)
          return null
        })
        .finally(() => { pending = null })
    }
    const statuses = await pending
    return current() ? statuses : null
  }
}
