import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import sessionExit from '../sessionExit'
import { announceLogin, invalidateTab, sessionBlocked } from '@/utils/sessionSync'

const stub = vi.hoisted(() => ({
  request: vi.fn(), sub: vi.fn(), notify: vi.fn(), clear: vi.fn(), reset: vi.fn(),
  delivery: vi.fn(), server: vi.fn(), local: vi.fn(), close: vi.fn(),
}))
vi.mock('@/utils/pushDelivery', () => ({ setPushDelivery: stub.delivery }))
vi.mock('@/api/client', () => ({ apiRequest: stub.request }))
vi.mock('@/api/webPush', () => ({ unsubscribeWebPush: stub.server }))
vi.mock('@/utils/webPushSubscription', () => ({
  getCurrentSubscription: stub.sub, unsubscribeLocal: stub.local, closePushNotifications: stub.close,
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 'test', clearTokens: stub.clear }) }))
vi.mock('@/stores/onboarding', () => ({ useOnboardingStore: () => ({ reset: stub.reset }) }))
vi.mock('@/stores/pdConsent', () => ({ usePDConsentStore: () => ({ reset: stub.reset }) }))
vi.mock('@/stores/passwordChange', () => ({ usePasswordChangeStore: () => ({ reset: stub.reset }) }))
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: stub.notify }) }))

let wrapper
const push = vi.fn().mockResolvedValue(undefined)
beforeEach(() => {
  vi.clearAllMocks()
  stub.delivery.mockResolvedValue(true)
  announceLogin()
  wrapper = mount({
    mixins: [sessionExit],
    methods: { closeGlobalSearch: vi.fn() },
    template: '<section v-if="!sessionClosing"><input /></section>',
  }, { global: { mocks: { $route: { path: '/news' }, $router: { push } } } })
})
afterEach(() => wrapper.unmount())

describe('Завершение сеанса', () => {
  it('снимает экран до ответа сервера и отправляет только один запрос', async () => {
    let finish
    stub.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = wrapper.vm.logout()
    await wrapper.vm.logout()
    await flushPromises()
    expect(wrapper.find('input').exists()).toBe(false)
    expect(stub.request).toHaveBeenCalledOnce()
    expect(stub.request).toHaveBeenCalledWith('/logout', expect.objectContaining({ method: 'POST' }))
    finish({ ok: true })
    await pending
    expect(stub.clear).toHaveBeenCalledOnce()
    expect(stub.reset).toHaveBeenCalledTimes(3)
    expect(push).toHaveBeenCalledWith('/')
    expect(stub.notify).not.toHaveBeenCalled()
  })
  it.each(['network', '401'])('предупреждает, когда сервер не подтвердил выход (%s)', async failure => {
    if (failure === 'network') stub.request.mockRejectedValueOnce(new Error())
    else stub.request.mockResolvedValueOnce({ ok: false, status: 401 })
    await wrapper.vm.logout()
    expect(stub.clear).toHaveBeenCalledOnce()
    expect(stub.delivery).toHaveBeenCalledOnce()
    expect(stub.delivery).toHaveBeenCalledWith(false, expect.any(Function))
    expect(sessionBlocked()).toBe(true)
    expect(stub.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }))
  })
  it.each([true, false])('явный выход закрывает карточки, сохраняя подписку, наличие подписки %s', async exists => {
    stub.sub.mockResolvedValue(exists ? { endpoint: 'https://push.example/device' } : null)
    stub.request.mockResolvedValueOnce({ ok: true })
    await wrapper.vm.logout()
    expect(stub.request).toHaveBeenCalledOnce()
    expect(stub.delivery.mock.calls.map(([state]) => state)).toEqual([false, true])
    expect(stub.server).not.toHaveBeenCalled()
    expect(stub.local).not.toHaveBeenCalled()
    expect(stub.close).toHaveBeenCalledOnce()
    expect(stub.notify).not.toHaveBeenCalled()
  })

  it('предупреждает, если браузер не смог закрыть карточки', async () => {
    stub.close.mockRejectedValueOnce(new Error())
    stub.request.mockResolvedValueOnce({ ok: true })
    await wrapper.vm.logout()
    expect(stub.notify).toHaveBeenCalledWith(expect.objectContaining({
      type: 'warning', prefix: expect.stringContaining('уведомлений'),
    }))
  })

  it('при зависании очистки не блокирует выход и не снимает запрет', async () => {
    vi.useFakeTimers()
    try {
      stub.close.mockReturnValueOnce(new Promise(() => {}))
      stub.request.mockResolvedValueOnce({ ok: true })
      const pending = wrapper.vm.logout()
      await vi.advanceTimersByTimeAsync(2000)
      await pending
      expect(stub.delivery).toHaveBeenCalledOnce()
      expect(stub.delivery).toHaveBeenCalledWith(false, expect.any(Function))
      expect(stub.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }))
      expect(stub.request).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('не отключает подписку, полученную после смены сеанса', async () => {
    let finish
    stub.close.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = wrapper.vm.logout()
    announceLogin()
    finish()
    await pending
    expect(stub.server).not.toHaveBeenCalled()
    expect(stub.local).not.toHaveBeenCalled()
    expect(stub.request).not.toHaveBeenCalled()
  })

  it('при истечении входа закрывает карточки, сохраняя разрешённую фоновую доставку', async () => {
    invalidateTab()
    await flushPromises()
    expect(stub.close).toHaveBeenCalledOnce()
    expect(stub.local).not.toHaveBeenCalled()
    expect(stub.delivery).not.toHaveBeenCalled()
    expect(stub.request).not.toHaveBeenCalled()
  })

  it('при смене пользователя в соседней вкладке не завершает новый сеанс', async () => {
    localStorage.setItem('buro.session.event', 'in:11111111-2222-4333-8444-555555555555')
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(stub.clear).toHaveBeenCalledOnce()
    expect(stub.request).not.toHaveBeenCalled()
    expect(stub.sub).not.toHaveBeenCalled()
    expect(stub.close).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith('/')
    expect(sessionBlocked()).toBe(true)
  })
})
