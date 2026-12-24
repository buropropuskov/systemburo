import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import sessionExit from '../sessionExit'
import { announceLogin, sessionBlocked } from '@/utils/sessionSync'

const stub = vi.hoisted(() => ({
  request: vi.fn(), sub: vi.fn(), notify: vi.fn(), clear: vi.fn(), reset: vi.fn(),
  server: vi.fn(), local: vi.fn(), close: vi.fn(),
}))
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
    expect(sessionBlocked()).toBe(true)
    expect(stub.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }))
  })
  it.each(['успех', 'ошибка сервера', 'ошибка браузера'])('завершает уведомления независимо (%s)', async mode => {
    const sub = { endpoint: 'https://push.example/device' }
    stub.sub.mockResolvedValueOnce(sub)
    if (mode === 'ошибка сервера') stub.server.mockRejectedValueOnce(new Error())
    if (mode === 'ошибка браузера') stub.local.mockRejectedValueOnce(new Error())
    stub.request.mockResolvedValueOnce({ ok: true })
    await wrapper.vm.logout()
    expect(stub.request).toHaveBeenCalledOnce()
    expect(stub.server).toHaveBeenCalledWith(sub.endpoint, expect.any(AbortSignal))
    expect(stub.local).toHaveBeenCalledWith(sub)
    expect(stub.close).toHaveBeenCalledOnce()
    if (mode === 'успех') expect(stub.notify).not.toHaveBeenCalled()
    else expect(stub.notify).toHaveBeenCalledWith(expect.objectContaining({
      type: 'warning', prefix: expect.stringContaining('уведомлений'),
    }))
  })

  it('закрывает показанные уведомления, даже если подписки уже нет', async () => {
    stub.sub.mockResolvedValueOnce(null)
    stub.request.mockResolvedValueOnce({ ok: true })
    await wrapper.vm.logout()
    expect(stub.close).toHaveBeenCalledOnce()
    expect(stub.local).not.toHaveBeenCalled()
    expect(stub.server).not.toHaveBeenCalled()
  })

  it('не ждёт ответа сети для отключения подписки и ограничивает ожидание сервера', async () => {
    vi.useFakeTimers()
    try {
      const sub = { endpoint: 'https://push.example/device' }
      let finish
      stub.sub.mockResolvedValueOnce(sub)
      stub.server.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      stub.request.mockResolvedValueOnce({ ok: true })
      const pending = wrapper.vm.logout()
      await vi.advanceTimersByTimeAsync(0)
      expect(stub.local).toHaveBeenCalledWith(sub)
      expect(stub.close).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(2000)
      await pending
      expect(stub.server.mock.calls[0][1].aborted).toBe(true)
      expect(stub.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }))
      expect(stub.request).toHaveBeenCalledOnce()
      announceLogin()
      finish({})
      await vi.advanceTimersByTimeAsync(0)
      expect(stub.local).toHaveBeenCalledOnce()
      expect(stub.close).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('не отключает подписку, полученную после смены сеанса', async () => {
    let finish
    stub.sub.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = wrapper.vm.logout()
    announceLogin()
    finish({ endpoint: 'https://push.example/next' })
    await pending
    expect(stub.server).not.toHaveBeenCalled()
    expect(stub.local).not.toHaveBeenCalled()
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
