import { apiRequest } from './client'

// apiRequest уже снимает оболочку { success, data }. Только сервер определяет сроки.
async function request(action, signal) {
  const response = await apiRequest('/auth/session' + action, {
    method: action ? 'POST' : 'GET',
    ...(action && { body: '{}' }),
    signal,
    silent: true,
    silent403: true,
    localServerErrors: true,
  })
  if (!response.ok) throw new Error('Не удалось проверить сеанс')
  return response.json()
}

export const getSessionTimeout = signal => request('', signal)
export const reportSessionActivity = signal => request('/activity', signal)
export const confirmSessionPresence = signal => request('/confirm', signal)
export const extendSession = signal => request('/extend', signal)
