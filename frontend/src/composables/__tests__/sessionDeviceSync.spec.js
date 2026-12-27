import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, reactive } from 'vue'
import { apiRequest } from '@/api/client'
import { DEVICE_CHANGED, deviceAction, updateCurrentDevice } from '@/api/devices'
import { announceLogin } from '@/utils/sessionSync'
import { useBrowserDevice } from '../useBrowserDevice'
import { useSessionTimeout } from '../useSessionTimeout'

let auth, permissions, scope, device, deadlines
vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/stores/permissions', () => ({ usePermissionsStore: () => permissions }))
vi.mock('@/stores/pdConsent', () => ({ usePDConsentStore: () => ({ required: false }) }))
vi.mock('@/stores/passwordChange', () => ({ usePasswordChangeStore: () => ({ required: false }) }))
vi.mock('@/utils/pushDelivery', () => ({ setPushDelivery: async () => true }))

const reply = data => ({ ok: true, status: 200, json: async () => data })
const flush = () => vi.advanceTimersByTimeAsync(0)
const calls = path => apiRequest.mock.calls.filter(([url]) => url === path)
const reads = () => calls('/auth/session').length

function start() {
  scope.run(() => {
    useBrowserDevice()
    useSessionTimeout()
  })
  return flush()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2031-02-01T04:30:00Z'))
  localStorage.clear()
  announceLogin()
  scope = effectScope()
  auth = reactive({ token: 't', userPayload: { user_id: 1, sid: 'a' } })
  permissions = reactive({ loaded: true })
  device = { current: true, id: 7, session_active: true, is_personal: false }
  const iso = minutes => new Date(Date.now() + minutes * 60000).toISOString()
  deadlines = {
    server_time: iso(0), expires_at: iso(960), warning_minutes: 10, grace_minutes: 5,
    idle_warning_at: iso(30), idle_expires_at: iso(35),
  }
  apiRequest.mockReset().mockImplementation(async path => {
    if (path === '/devices/bind') return reply({ devices: [device] })
    if (path === '/auth/session') return reply(deadlines)
    return reply({})
  })
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('Notification', { permission: 'denied' })
})

afterEach(() => {
  scope.stop()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('после входа ждёт права для привязки и не перечитывает уже полученные сроки', async () => {
  permissions.loaded = false
  await start()
  expect(reads()).toBe(1)
  expect(calls('/devices/bind')).toHaveLength(0)
  permissions.loaded = true
  await flush()
  expect(calls('/devices/bind')).toHaveLength(1)
  expect(reads()).toBe(1)
})

it('при загрузке с push оповещает вкладки об устройствах без второго чтения сеанса', async () => {
  const changed = vi.spyOn(window, 'dispatchEvent')
  const sub = { endpoint: 'endpoint', toJSON: () => ({ keys: { p256dh: 'a', auth: 'b' } }) }
  const registration = { update: vi.fn(), pushManager: { getSubscription: async () => sub } }
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => registration } })
  vi.stubGlobal('PushManager', {})
  vi.stubGlobal('Notification', { permission: 'granted' })
  const initial = deadlines
  const first = Promise.withResolvers()
  deadlines = first.promise
  await start()
  expect(calls('/notifications/push/subscribe')).toHaveLength(1)
  expect(changed.mock.calls.filter(([e]) => e.type === DEVICE_CHANGED)).toHaveLength(2)
  const newValue = localStorage.getItem(DEVICE_CHANGED)
  expect(newValue).toBeTruthy()
  window.dispatchEvent(new StorageEvent('storage', { key: DEVICE_CHANGED, newValue }))
  first.resolve(initial)
  await flush()
  expect(reads()).toBe(1)
})

it('перечитывает сроки по сигналам прежней версии и при возврате сети', async () => {
  await start()
  window.dispatchEvent(new Event('online'))
  await flush()
  expect(calls('/devices/bind')).toHaveLength(2)
  expect(reads()).toBe(2)
  window.dispatchEvent(new StorageEvent('storage', { key: DEVICE_CHANGED, newValue: String(Date.now()) }))
  await flush()
  expect(reads()).toBe(3)
})

it('отбрасывает запоздалый ответ привязки после входа другого владельца', async () => {
  const first = Promise.withResolvers()
  const changed = vi.spyOn(window, 'dispatchEvent')
  apiRequest.mockReturnValueOnce(first.promise)
  await start()
  expect(apiRequest.mock.calls[0][0]).toBe('/devices/bind')
  announceLogin()
  auth.userPayload = { user_id: 2, sid: 'b' }
  await flush()
  first.resolve(reply({ devices: [{ ...device, id: 8 }] }))
  await flush()
  expect(changed.mock.calls.filter(([e]) => e.type === DEVICE_CHANGED)).toHaveLength(1)
  expect(reads()).toBe(2)
})

it('сохраняет одну дополнительную сверку при изменении режима во время первого GET', async () => {
  const initial = deadlines
  const first = Promise.withResolvers()
  deadlines = first.promise
  await start()
  await updateCurrentDevice({ is_personal: true, show_details_after_logout: false })
  const newValue = localStorage.getItem(DEVICE_CHANGED)
  expect(reads()).toBe(1)
  deadlines = { ...initial, idle_warning_at: null, idle_expires_at: null }
  first.resolve(initial)
  await flush()
  expect(reads()).toBe(2)
  window.dispatchEvent(new StorageEvent('storage', { key: DEVICE_CHANGED, newValue }))
  await flush()
  expect(reads()).toBe(3)
  await deviceAction(7, 'revoke')
  await flush()
  expect(reads()).toBe(4)
})

it.each([{ id: 8 }, { is_personal: true }, { session_active: false }])(
  'при возврате сети перепроверяет изменившуюся привязку %j', async change => {
    await start()
    device = { ...device, ...change }
    window.dispatchEvent(new Event('online'))
    await flush()
    expect(calls('/devices/bind')).toHaveLength(2)
    // Первое чтение при входе, затем возврат сети и уточнение после привязки.
    expect(reads()).toBe(3)
  },
)
