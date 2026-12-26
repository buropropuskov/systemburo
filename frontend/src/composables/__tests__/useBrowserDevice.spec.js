import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, reactive } from 'vue'
import { useBrowserDevice } from '../useBrowserDevice'
import { apiRequest } from '@/api/client'
import { announceLogin } from '@/utils/sessionSync'
import { deviceAction, updateCurrentDevice, listUserDevices, revokeUserDevice, renameDevice } from '@/api/devices'

let auth, scope, subscription, cache, update
vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/stores/permissions', () => ({ usePermissionsStore: () => ({ loaded: true }) }))
vi.mock('@/stores/pdConsent', () => ({ usePDConsentStore: () => ({ required: false }) }))
vi.mock('@/stores/passwordChange', () => ({ usePasswordChangeStore: () => ({ required: false }) }))

const reply = (status = 200) => ({ status, ok: status === 200, json: async () => ({ devices: [{ current: true }] }) })
const flush = () => vi.advanceTimersByTimeAsync(0)
function start() { scope.run(useBrowserDevice); return flush() }

beforeEach(() => {
  vi.useFakeTimers()
  announceLogin()
  scope = effectScope()
  auth = reactive({ token: 't', userPayload: { user_id: 1, sid: 'a' } })
  apiRequest.mockReset().mockResolvedValue(reply())
  subscription = vi.fn().mockResolvedValue({ endpoint: 'endpoint', toJSON: () => ({ keys: { auth: 'a', p256dh: 'b' } }) })
  cache = { put: vi.fn(), delete: vi.fn() }
  update = vi.fn()
  vi.stubGlobal('caches', { open: async () => cache })
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => ({
    update, pushManager: { getSubscription: subscription },
  }) } })
  vi.stubGlobal('PushManager', {})
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() })
})
afterEach(() => {
  scope.stop()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('после входа обновляет worker и подтверждает уже существующую подписку без вопроса', async () => {
  await start()
  expect(update).toHaveBeenCalledOnce()
  expect(apiRequest).toHaveBeenCalledWith('/devices/bind', expect.objectContaining({ method: 'POST' }))
  expect(apiRequest).toHaveBeenCalledWith('/notifications/push/subscribe', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ endpoint: 'endpoint', keys: { p256dh: 'b', auth: 'a' }, auto: true }),
  }))
  expect(Notification.requestPermission).not.toHaveBeenCalled()
  expect(cache.put).toHaveBeenCalledOnce()
})

it('при отказе автоматической привязки не включает уведомления за сменщика', async () => {
  apiRequest.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply(409))
  await start()
  await vi.advanceTimersByTimeAsync(61000)
  expect(apiRequest).toHaveBeenCalledTimes(2)
  expect(cache.put).not.toHaveBeenCalled()
})

it('не отправляет старую подписку после смены сеанса во время запроса к браузеру', async () => {
  let finish
  subscription.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await start()
  announceLogin()
  finish({ endpoint: 'old', toJSON: () => ({}) })
  await flush()
  expect(apiRequest).toHaveBeenCalledTimes(1)
  expect(cache.put).not.toHaveBeenCalled()
})

it('повторяет сверку при возврате сети и не запрашивает разрешение за человека', async () => {
  apiRequest.mockRejectedValueOnce(new Error())
  Notification.permission = 'denied'
  await start()
  window.dispatchEvent(new Event('online'))
  await flush()
  expect(apiRequest).toHaveBeenCalledTimes(2)
  expect(Notification.requestPermission).not.toHaveBeenCalled()
  expect(subscription).not.toHaveBeenCalled()
  expect(cache.put).not.toHaveBeenCalled()
})

it('при замещении не регистрирует устройство', async () => {
  auth.isImpersonating = true
  await start()
  expect(apiRequest).not.toHaveBeenCalled()
})

it('использует идентификаторы устройств и отдельные операции администратора', async () => {
  await updateCurrentDevice({ is_personal: true, show_details_after_logout: false })
  await renameDevice(4, 'Телефон')
  await deviceAction(4, 'disable-push')
  await listUserDevices(7)
  await revokeUserDevice(7, 4)
  expect(apiRequest.mock.calls.map(([url, opts]) => [url, opts.method, opts.body])).toEqual([
    ['/devices/current', 'PUT', '{"is_personal":true,"show_details_after_logout":false}'],
    ['/devices/4/rename', 'POST', '{"label":"Телефон"}'],
    ['/devices/4/disable-push', 'POST', '{}'],
    ['/admin/users/7/devices', 'GET', undefined],
    ['/admin/users/7/devices/4/revoke', 'POST', '{}'],
  ])
})
