import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

// #974: navigator.serviceWorker и Notification нет в jsdom - реальные обёртки
// над ними (utils/webPushSubscription.js) мокаются целиком, а Notification
// подменяется глобально, чтобы composable мог прочитать permission/дёрнуть
// requestPermission как в настоящем браузере.

vi.mock('@/api/devices', () => ({
  listDevices: vi.fn(),
  deviceAction: vi.fn(),
  updateCurrentDevice: vi.fn(),
  DEVICE_CHANGED: 'buro.device.changed',
  announceDeviceChange: vi.fn(),
}))
vi.mock('@/utils/pushDelivery', () => ({ setPushDelivery: vi.fn().mockResolvedValue(true) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 't' }) }))
vi.mock('@/api/webPush', () => ({
  getWebPushStatus: vi.fn(),
  subscribeWebPush: vi.fn(),
  unsubscribeWebPush: vi.fn(),
}))
vi.mock('@/utils/webPushSubscription', () => ({
  isPushSupported: vi.fn(),
  getCurrentSubscription: vi.fn(),
  subscribeToPush: vi.fn(),
  unsubscribeLocal: vi.fn(),
  closePushNotifications: vi.fn(),
}))
vi.mock('@/utils/webPushPlatform', () => ({
  needsIosHomeScreenInstall: vi.fn(() => false),
  iosNeedsSafari: vi.fn(() => false),
}))
const notify = vi.fn()
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }))

import WebPushSettings from '../WebPushSettings.vue'
import { listDevices, deviceAction, updateCurrentDevice } from '@/api/devices'
import { closePushNotifications } from '@/utils/webPushSubscription'
const current = { id: 1, current: true, label: 'Рабочий компьютер', push_enabled: false, push_active: false }
const enabled = { ...current, push_enabled: true, push_active: true }
let mounted
import { getWebPushStatus, subscribeWebPush, unsubscribeWebPush } from '@/api/webPush'
import {
  isPushSupported,
  getCurrentSubscription,
  subscribeToPush,
  unsubscribeLocal,
} from '@/utils/webPushSubscription'
import { needsIosHomeScreenInstall, iosNeedsSafari } from '@/utils/webPushPlatform'

function mountBlock() {
  mounted = mount(WebPushSettings)
  return mounted
}

describe('WebPushSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    notify.mockClear()
    listDevices.mockResolvedValue([current])
    isPushSupported.mockReturnValue(true)
    needsIosHomeScreenInstall.mockReturnValue(false)
    // Возврат мока clearAllMocks не трогает - без явного сброса состояние iOS-подсказки
    // из предыдущего теста утекает в следующий.
    iosNeedsSafari.mockReturnValue(false)
    getCurrentSubscription.mockResolvedValue(null)
    getWebPushStatus.mockResolvedValue({ public_key: 'server-key', enabled: true, devices: [] })
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn().mockResolvedValue('granted') })
  })

  afterEach(() => {
    mounted?.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('браузер без поддержки push - своё сообщение, кнопки нет', async () => {
    isPushSupported.mockReturnValue(false)
    const wrapper = mountBlock()
    await flushPromises()

    expect(wrapper.find('[data-testid="webpush-unsupported"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="webpush-enable"]').exists()).toBe(false)
  })

  it('iOS вне экрана "Домой" - пошаговая инструкция приоритетнее фичедетекта, формулировка без "только iPhone"', async () => {
    needsIosHomeScreenInstall.mockReturnValue(true)
    const wrapper = mountBlock()
    await flushPromises()

    const hint = wrapper.find('[data-testid="webpush-ios-hint"]')
    expect(hint.text()).toContain('iOS (iPhone и iPad)')
    expect(hint.text()).toContain('экран «Домой»')
    expect(hint.findAll('.webpush__steps li')).toHaveLength(4)
    expect(hint.text()).toContain('Поделиться')
    expect(wrapper.find('[data-testid="webpush-enable"]').exists()).toBe(false)
  })

  // Живой iPhone (#974): зашли через Chrome и получили инструкцию для Safari, которую
  // из Chrome выполнить нельзя - ярлык оттуда push не даёт.
  it('сторонний браузер на iOS - ведём в Safari, а не предлагаем ставить на «Домой»', async () => {
    iosNeedsSafari.mockReturnValue(true)
    needsIosHomeScreenInstall.mockReturnValue(false)
    const wrapper = mountBlock()
    await flushPromises()

    const hint = wrapper.find('[data-testid="webpush-ios-safari-hint"]')
    expect(hint.exists()).toBe(true)
    // Текст обязан снимать возражение «я принципиально не пользуюсь Safari»: он нужен
    // один раз для установки, повседневный браузер остаётся прежним.
    expect(hint.text()).toContain('Менять браузер не нужно')
    expect(hint.text()).toContain('один раз')
    expect(hint.find('[data-testid="webpush-copy-url"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="webpush-ios-hint"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="webpush-enable"]').exists()).toBe(false)
  })

  it('сервер не настроил push - блок неактивен с честной подписью', async () => {
    getWebPushStatus.mockResolvedValue({ public_key: null, enabled: false, devices: [] })
    const wrapper = mountBlock()
    await flushPromises()

    expect(wrapper.find('[data-testid="webpush-not-configured"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="webpush-enable"]').exists()).toBe(false)
  })

  it('разрешение запрещено в браузере - кнопка недоступна, есть подсказка про замок', async () => {
    vi.stubGlobal('Notification', { permission: 'denied', requestPermission: vi.fn() })
    const wrapper = mountBlock()
    await flushPromises()

    expect(wrapper.find('[data-testid="webpush-denied"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="webpush-denied"]').text()).toContain('замка')
    expect(wrapper.find('[data-testid="webpush-enable"]').exists()).toBe(false)
  })

  it('разрешение не запрошено - "Включить" запрашивает разрешение и шлёт подписку на сервер', async () => {
    const fakeSubscription = {
      endpoint: 'https://push.example/device-1',
      toJSON: () => ({ keys: { p256dh: 'p-key', auth: 'a-key' } }),
    }
    subscribeToPush.mockResolvedValue(fakeSubscription)
    subscribeWebPush.mockResolvedValue({ id: 1 })

    const wrapper = mountBlock()
    await flushPromises()
    expect(wrapper.find('[data-testid="webpush-default"]').exists()).toBe(true)

    listDevices.mockResolvedValue([enabled])
    getCurrentSubscription.mockResolvedValue(fakeSubscription)
    Notification.permission = 'granted'
    await wrapper.get('[data-testid="webpush-enable"] input').setValue(true)
    await flushPromises()

    expect(Notification.requestPermission).toHaveBeenCalled()
    expect(subscribeToPush).toHaveBeenCalledWith('server-key')
    expect(subscribeWebPush).toHaveBeenCalledWith({
      endpoint: 'https://push.example/device-1',
      p256dh: 'p-key',
      auth: 'a-key',
    })
    expect(wrapper.find('[data-testid="webpush-enabled"]').exists()).toBe(true)
  })

  it('при отказе не отписывает общий браузер и сообщает об ошибке', async () => {
    const fakeSubscription = { endpoint: 'https://push.example/device-1', toJSON: () => ({ keys: {} }) }
    subscribeToPush.mockResolvedValue(fakeSubscription)
    subscribeWebPush.mockRejectedValue(new Error('Сервер занят'))
    const wrapper = mountBlock()
    await flushPromises()
    await wrapper.get('[data-testid="webpush-enable"] input').setValue(true)
    await flushPromises()
    expect(subscribeWebPush).toHaveBeenCalledOnce()
    expect(unsubscribeLocal).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }))
    expect(wrapper.get('[data-testid="webpush-default"] input').element.checked).toBe(false)
  })

  it('отключает только доставку текущего владельца, сохраняя подписку браузера', async () => {
    Notification.permission = 'granted'
    getCurrentSubscription.mockResolvedValue({ endpoint: 'https://push.example/device-1' })
    listDevices.mockResolvedValue([enabled])
    const wrapper = mountBlock()
    await flushPromises()
    expect(wrapper.get('[data-testid="webpush-enabled"] input').element.checked).toBe(true)
    listDevices.mockResolvedValue([current])
    await wrapper.get('[data-testid="webpush-disable"] input').setValue(false)
    await flushPromises()
    expect(deviceAction).toHaveBeenCalledWith(1, 'disable-push')
    expect(closePushNotifications).toHaveBeenCalledOnce()
    expect(unsubscribeWebPush).not.toHaveBeenCalled()
    expect(unsubscribeLocal).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="webpush-default"]').exists()).toBe(true)
  })

  it('при запрете уведомлений список устройств и отзыв остаются доступны', async () => {
    Notification.permission = 'denied'
    listDevices.mockResolvedValue([enabled, {
      id: 2, label: 'Мой телефон', last_login_at: '2026-08-01T10:00:00Z', push_enabled: false,
    }])
    const wrapper = mountBlock()
    await flushPromises()
    const rows = wrapper.findAll('.webpush__device')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('На паузе')
    expect(rows[1].text()).toContain('Мой телефон')
    expect(rows[1].text()).toContain('Последний вход')
    expect(rows[1].text()).toContain('2026')
    expect(rows[1].text()).toContain('Выключены')
    expect(rows[1].element.disabled).toBe(false)
  })

  it('при переходе в общий режим сбрасывает подробности', async () => {
    listDevices.mockResolvedValue([{ ...enabled, is_personal: true, show_details_after_logout: true }])
    const wrapper = mountBlock()
    await flushPromises()
    await wrapper.get('input[aria-label="Личное устройство"]').setValue(false)
    expect(updateCurrentDevice).toHaveBeenCalledWith({ is_personal: false, show_details_after_logout: false })
  })

  it('личный режим не включает подробности без отдельного выбора', async () => {
    const wrapper = mountBlock()
    await flushPromises()
    expect(wrapper.find('input[aria-label="Подробности после выхода"]').exists()).toBe(false)
    await wrapper.get('input[aria-label="Личное устройство"]').setValue(true)
    expect(updateCurrentDevice).toHaveBeenCalledWith({ is_personal: true, show_details_after_logout: false })
  })
})
