import { apiRequest } from './client'
import { sessionStamp } from '@/utils/sessionSync'

export const DEVICE_CHANGED = 'buro.device.changed'

export function announceDeviceChange() {
  window.dispatchEvent(new Event(DEVICE_CHANGED))
  try { localStorage.setItem(DEVICE_CHANGED, String(Date.now())) } catch { /* Сверим при возврате. */ }
}

async function request(path, method = 'GET', body = {}) {
  const stamp = sessionStamp()
  const res = await apiRequest(path, {
    method, silent: true, silent403: true, localServerErrors: true,
    ...(method !== 'GET' && { body: JSON.stringify(body) }),
  })
  if (!res.ok) {
    const error = new Error('Не удалось выполнить операцию с устройством')
    error.status = res.status
    throw error
  }
  if (method === 'GET' || path === '/devices/bind') {
    const result = await res.json()
    if (stamp !== sessionStamp() || !Array.isArray(result?.devices)) throw new Error('Не удалось получить устройства')
    return result.devices
  }
  if (stamp === sessionStamp()) announceDeviceChange()
}

export const listDevices = () => request('/devices')
export const bindDevice = () => request('/devices/bind', 'POST')
export const listUserDevices = userId => request(`/admin/users/${userId}/devices`)
export const updateCurrentDevice = ({ is_personal, show_details_after_logout }) =>
  request('/devices/current', 'PUT', { is_personal, show_details_after_logout })
export const deviceAction = (id, action) => request(`/devices/${id}/${action}`, 'POST')
export const renameDevice = (id, label) => request(`/devices/${id}/rename`, 'POST', { label })
export const revokeUserDevice = (userId, id) => request(`/admin/users/${userId}/devices/${id}/revoke`, 'POST')
