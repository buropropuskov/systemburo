import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { h, reactive } from 'vue'
import { apiRequest } from '@/api/client'
import { announceDeviceChange } from '@/api/devices'
import { useBrowserDevice } from '@/composables/useBrowserDevice'
import { announceLogin } from '@/utils/sessionSync'
import WebPushSettings from '../WebPushSettings.vue'

let auth, wrapper
vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/stores/permissions', () => ({ usePermissionsStore: () => ({ loaded: true }) }))
vi.mock('@/stores/pdConsent', () => ({ usePDConsentStore: () => ({ required: false }) }))
vi.mock('@/stores/passwordChange', () => ({ usePasswordChangeStore: () => ({ required: false }) }))
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }))

const retry = '[data-testid="webpush-retry"]'
const toggle = 'input[aria-label="Получать уведомления"]'
const badges = () => wrapper.findAll('.webpush__device .badge').map(node => node.text())
const reply = (data, status = 200) => ({ status, ok: status === 200, json: async () => data })
const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms)
  await flushPromises()
}

afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

// Подписка уже есть. При входе и в настройках используется один и тот же браузер.
async function open(fault) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-03-16T08:00:00Z'))
  announceLogin()
  auth = reactive({ token: 'test', userPayload: { user_id: 1, sid: 1 } })
  const state = { fault, enabled: true, other: true, confirmations: [], marks: new Map(), writes: 0 }
  const cache = {
    match: async key => state.marks.has(key) ? new Response(state.marks.get(key)) : undefined,
    delete: async key => state.marks.delete(key),
    put: async (key, response) => {
      state.writes++
      if (state.fault === 'write') throw new Error('Запись недоступна')
      if (state.fault === 'retry-write') await new Promise(resolve => { state.finish = resolve })
      state.marks.set(key, await response.text())
    },
  }
  const registration = {
    getNotifications: async () => [],
    update: vi.fn(),
    pushManager: { getSubscription: async () => ({
      endpoint: 'fixture', toJSON: () => ({ keys: { auth: 'a', p256dh: 'b' } }),
    }) },
  }
  vi.stubGlobal('PushManager', {})
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() })
  vi.stubGlobal('caches', { open: async () => cache })
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => registration } })
  apiRequest.mockImplementation(async (path, options = {}) => {
    const mine = { id: 1, current: true, label: 'Браузер', is_personal: true, session_active: true,
      push_enabled: state.enabled, push_active: state.enabled }
    if (path === '/devices/bind' || path === '/devices') {
      return reply({ devices: [mine,
        { id: 2, label: 'Телефон', push_enabled: state.other, push_active: state.other },
        { id: 3, label: 'Ноутбук', push_enabled: false, push_active: false },
      ] })
    }
    if (path === '/notifications/push/status') {
      if (state.fault === 'status') throw new TypeError('Нет связи')
      if (state.fault === 'disabled') return reply({ enabled: false, public_key: '' })
      return reply({ enabled: true, public_key: 'fixture' })
    }
    if (path === '/notifications/push/subscribe') {
      state.confirmations.push(JSON.parse(options.body))
      if (!state.enabled) return reply({}, 409)
      if (state.fault === 'pending') await new Promise(resolve => { state.finish = resolve })
      return reply({})
    }
    if (path === '/devices/1/disable-push' && options.method === 'POST') {
      if (state.fault === 'disable') return reply({}, 500)
      state.enabled = false
      return reply({})
    }
    throw new Error('Неожиданный запрос ' + path)
  })
  wrapper = mount({
    setup() {
      useBrowserDevice()
      return () => h(WebPushSettings, { key: auth.userPayload.sid })
    },
  }, { global: { stubs: {
    BaseModal: { template: '<section><slot /><slot name="actions" /></section>' }, AppIcon: true,
  } } })
  await settle()
  return state
}

it('после отказа локальной записи сохраняет выбор и даёт подтвердить доставку повторно', async () => {
  const state = await open('write')
  expect(state.marks.has('/push-delivery')).toBe(false)
  expect(wrapper.text()).toContain('Не удалось подтвердить доставку. Настройка сохранена')
  expect(wrapper.text()).not.toContain('до 90 дней')
  expect(badges()).toEqual(['На паузе', 'Включены', 'Выключены'])
  expect(wrapper.find(toggle).exists()).toBe(false)
  expect(wrapper.get(retry).text()).toBe('Повторить')
  state.fault = 'retry-write'
  await wrapper.get(retry).trigger('click')
  await settle()
  expect(wrapper.get(retry).element.disabled).toBe(true)
  expect(badges()[0]).toBe('Проверка')
  state.finish()
  await settle()
  expect(state.marks.get('/push-delivery')).toBeTruthy()
  expect(wrapper.get(toggle).element.checked).toBe(true)
  expect(wrapper.find(retry).exists()).toBe(false)
  expect(wrapper.text()).toContain('до 90 дней')
  expect(badges()).toEqual(['Включены', 'Включены', 'Выключены'])
  expect(state.confirmations.length).toBeGreaterThan(0)
  expect(state.confirmations.every(request => request.auto)).toBe(true)
  expect(Notification.requestPermission).not.toHaveBeenCalled()
})

it('при сбое записи повторяет только локальное действие, без бесконечных попыток', async () => {
  const state = await open('write')
  await settle(4999)
  expect(state.writes).toBe(1)
  await settle(1)
  expect(state.writes).toBe(2)
  await settle(10000)
  expect(state.writes).toBe(3)
  await settle(60000)
  expect(state.writes).toBe(4)
  expect(state.confirmations).toHaveLength(1)
  expect(badges()[0]).toBe('На паузе')
  state.fault = null
  await wrapper.get(retry).trigger('click')
  await settle()
  expect(state.confirmations).toHaveLength(1)
  expect(badges()[0]).toBe('Включены')
})

it('возвращает актуальное состояние других устройств при изменении списка во время повтора', async () => {
  const state = await open('write')
  state.fault = 'retry-write'
  await wrapper.get(retry).trigger('click')
  await settle()
  state.other = false
  announceDeviceChange()
  state.finish()
  await settle()
  expect(badges()).toEqual(['Включены', 'Выключены', 'Выключены'])
})

it('отменяет запоздалое сохранение после ручного отключения в карточке устройства', async () => {
  const state = await open('retry-write')
  await wrapper.get('.webpush__device').trigger('click')
  await wrapper.get('input[aria-label="Отключить уведомления"]').setValue(false)
  await wrapper.get('[data-testid="device-confirm"]').trigger('click')
  await settle()
  expect(state.enabled).toBe(false)
  state.finish()
  await settle(65000)
  expect(state.marks.has('/push-delivery')).toBe(false)
  expect(badges()[0]).toBe('Выключены')
})

it('после отказа отключения допускает ручную сверку сохранённого выбора', async () => {
  const state = await open('write')
  state.fault = 'disable'
  await wrapper.get('.webpush__device').trigger('click')
  await wrapper.get('input[aria-label="Отключить уведомления"]').setValue(false)
  await wrapper.get('[data-testid="device-confirm"]').trigger('click')
  await settle()
  expect(state.enabled).toBe(true)
  expect(badges()[0]).toBe('На паузе')
  state.fault = null
  await wrapper.get(retry).trigger('click')
  await settle()
  expect(badges()[0]).toBe('Включены')
  expect(state.confirmations).toHaveLength(2)
  expect(state.confirmations.every(request => request.auto)).toBe(true)
  expect(Notification.requestPermission).not.toHaveBeenCalled()
})

it('при обрыве чтения статуса предлагает повторить проверку, не объявляя сервер отключённым', async () => {
  const state = await open('status')
  expect(wrapper.text()).toContain('Не удалось проверить настройки уведомлений')
  expect(wrapper.text()).not.toContain('отключены на сервере')
  expect(badges()).toEqual(['Нет данных', 'Включены', 'Выключены'])
  state.fault = null
  await wrapper.get(retry).trigger('click')
  await settle()
  expect(wrapper.get(toggle).element.checked).toBe(true)
  expect(badges()[0]).toBe('Включены')
  expect(Notification.requestPermission).not.toHaveBeenCalled()
})

it('при подтверждённом отключении на сервере показывает паузу только у ранее включённых устройств', async () => {
  await open('disabled')
  expect(wrapper.text()).toContain('Уведомления отключены на сервере')
  expect(wrapper.find(retry).exists()).toBe(false)
  expect(badges()).toEqual(['На паузе', 'На паузе', 'Выключены'])
})

it.each([
  ['отключения на паузе', 'write'],
  ['отключения во время сверки', 'pending'],
  ['смены пользователя', 'pending'],
])('не возобновляет доставку после %s', async (reason, fault) => {
  const state = await open(fault)
  if (fault === 'pending') expect(state.finish).toBeTypeOf('function')
  if (reason !== 'смены пользователя') {
    await wrapper.get('.webpush__device').trigger('click')
    await wrapper.get('input[aria-label="Отключить уведомления"]').setValue(false)
    await wrapper.get('[data-testid="device-confirm"]').trigger('click')
  } else {
    state.enabled = false
    announceLogin()
    auth.userPayload = { user_id: 2, sid: 2 }
  }
  await settle()
  expect(state.enabled).toBe(false)
  state.fault = null
  state.finish?.()
  await settle(65000)
  expect(state.marks.has('/push-delivery')).toBe(false)
  expect(badges()).toEqual(['Выключены', 'Включены', 'Выключены'])
  expect(wrapper.get(toggle).element.checked).toBe(false)
  expect(Notification.requestPermission).not.toHaveBeenCalled()
})
