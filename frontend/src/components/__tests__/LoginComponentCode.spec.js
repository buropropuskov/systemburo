import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import LoginComponent from '@/components/LoginComponent.vue'
import { apiRequest } from '@/api/client'
import { closePushNotifications } from '@/utils/webPushSubscription'
import { setPushDelivery } from '@/utils/pushDelivery'
import { beginLogout, sessionStamp } from '@/utils/sessionSync'

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/stores/contacts', () => ({ useContactsStore: () => ({ fetch: vi.fn() }) }))
vi.mock('@/utils/webPushSubscription', () => ({ closePushNotifications: vi.fn().mockResolvedValue() }))
vi.mock('@/utils/pushDelivery', () => ({ setPushDelivery: vi.fn().mockResolvedValue(true) }))

const auth = { token: null, setTokens: vi.fn(value => { auth.token = value }) }
const credentials = { username: 'test-account', password: 'test-input' }
const first = '00000000-0000-4000-8000-000000000001'
const second = '00000000-0000-4000-8000-000000000002'
const push = vi.fn()
const page = new DOMWrapper(document.body)
let wrapper
const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')

function installLocks(request) {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: request && { request } })
}

function mountLogin() {
  return mount(LoginComponent, {
    attachTo: document.body,
    global: {
      stubs: { PasswordRecoveryModal: true },
      mocks: { $router: { push }, $route: { query: { redirect: '/table/cars' } } },
    },
  })
}

function response(data, status = 200, headers = {}) {
  // Успех /login клиент уже распаковал из data.
  return {
    status,
    ok: status === 200,
    headers: { get: key => headers[key] ?? null },
    json: async () => data,
    text: async () => JSON.stringify(data),
  }
}

function prompt(overrides) {
  return response({
    login_code: {
      challenge_id: first,
      masked_email: 't•••@example.test',
      expires_in: 300,
      resend_after: 60,
      state: 'sent',
      ...overrides,
    },
  })
}

function request(index) {
  const [path, options] = apiRequest.mock.calls[index]
  expect(path).toBe('/login')
  expect(options.method).toBe('POST')
  return JSON.parse(options.body)
}

function expectPending() {
  expect(auth.setTokens).not.toHaveBeenCalled()
  expect(setPushDelivery).not.toHaveBeenCalled()
  expect(closePushNotifications).not.toHaveBeenCalled()
  expect(wrapper.emitted('login-success')).toBeUndefined()
  expect(push).not.toHaveBeenCalled()
}

async function start(result = prompt(), form = wrapper, account = credentials) {
  apiRequest.mockResolvedValueOnce(result)
  await form.get('[data-testid="login-input-username"]').setValue(account.username)
  await form.get('[data-testid="login-input-password"]').setValue(account.password)
  await form.get('[data-testid="login-form"]').trigger('submit')
  await vi.advanceTimersByTimeAsync(0)
}

async function verify(code = '012345') {
  await page.get('[autocomplete="one-time-code"]').setValue(code)
  await page.get('.mail-window form').trigger('submit')
  await vi.advanceTimersByTimeAsync(0)
}

describe('Вход с кодом из письма', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'))
    localStorage.clear()
    sessionStorage.clear()
    vi.clearAllMocks()
    apiRequest.mockReset()
    auth.token = null
    wrapper = mountLogin()
  })

  afterEach(() => {
    if (wrapper.exists()) wrapper.unmount()
    if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks)
    else Reflect.deleteProperty(navigator, 'locks')
    vi.useRealTimers()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('ждёт кода без сеанса, подтверждает его с той же парой и завершает обычный вход', async () => {
    const stamp = sessionStamp()
    await start()
    expect(request(0)).toEqual(credentials)
    expect(wrapper.find('.mail-window').exists()).toBe(false)
    expect(page.get('.mail-window').text()).toContain('t•••@example.test')
    expect(wrapper.get('[data-testid="login-input-password"]').element.value).toBe('')
    expect(wrapper.get('[data-testid="login-button-submit"]').element.disabled).toBe(true)
    await wrapper.get('[data-testid="login-form"]').trigger('submit')
    expect(apiRequest).toHaveBeenCalledTimes(1)
    expectPending()
    expect(sessionStamp()).toBe(stamp)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)

    apiRequest.mockResolvedValueOnce(prompt({ state: 'invalid', expires_in: 286, resend_after: 46 }))
    await verify()
    expect(request(1)).toEqual({ ...credentials, challenge_id: first, code: '012345' })
    expect(page.get('#mail-status').text()).toContain('Неверный код')
    expect(document.activeElement).toBe(page.get('.digits').element)
    expect(document.activeElement.selectionStart).toBe(0)
    expect(document.activeElement.selectionEnd).toBe(6)
    expect(page.get('[role="timer"]').text()).toContain('0:46')
    expectPending()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)

    apiRequest.mockResolvedValueOnce(response({ token: 'verified' }))
    await verify('007890')
    expect(request(2)).toEqual({ ...credentials, challenge_id: first, code: '007890' })
    expect(auth.setTokens).toHaveBeenCalledExactlyOnceWith('verified')
    expect(sessionStamp()).not.toBe(stamp)
    expect(setPushDelivery).toHaveBeenCalledTimes(1)
    expect(page.find('.mail-window').exists()).toBe(false)
    expect(push).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1500)
    expect(wrapper.emitted('login-success')).toEqual([[{ token: 'verified' }]])
    expect(push).toHaveBeenCalledExactlyOnceWith('/table/cars')
  })

  it('при повторе не шлёт старый код, меняет номер попытки и не дублирует отправку', async () => {
    await start(prompt({ resend_after: 1 }))
    await page.get('.digits').setValue('002012')
    await vi.advanceTimersByTimeAsync(1000)
    let finish
    apiRequest.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const button = page.get('.opts button')
    await Promise.all([button.trigger('click'), button.trigger('click')])
    await page.get('.mail-window form').trigger('submit')
    expect(apiRequest).toHaveBeenCalledTimes(2)
    expect(request(1)).toEqual({ ...credentials, challenge_id: first, resend_code: true })
    expect(page.get('.confirm-btn').text()).toBe('Отправляем…')
    finish(prompt({ challenge_id: second }))
    await vi.advanceTimersByTimeAsync(0)
    expect(page.get('.digits').element.value).toBe('')
    expect(page.get('[role="timer"]').text()).toContain('1:00')
    expect(page.get('#mail-status').text()).toContain('Отправили новый код')
    apiRequest.mockResolvedValueOnce(prompt({ challenge_id: second, state: 'locked', resend_after: 1 }))
    await verify()
    expect(request(2)).toEqual({ ...credentials, challenge_id: second, code: '012345' })
    expectPending()
  })

  it('после закрытия не принимает даже запоздавший JSON и не сбрасывает новую попытку', async () => {
    await start()
    let finish
    const json = new Promise(resolve => { finish = resolve })
    apiRequest.mockResolvedValueOnce({ ok: true, json: () => json })
    await verify()
    const { signal } = apiRequest.mock.calls[1][1]
    await page.get('.mail-window form').trigger('submit')
    expect(apiRequest).toHaveBeenCalledTimes(2)
    expect(page.get('.confirm-btn').text()).toBe('Проверяем…')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(signal.aborted).toBe(true)
    expect(page.find('.mail-window').exists()).toBe(false)
    expect(wrapper.vm.loginStep).toBeNull()
    await start(prompt({ challenge_id: second }))
    expect(request(2)).toEqual(credentials)
    finish({ token: 'obsolete' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(page.get('.digits').element.value).toBe('')
    expect(wrapper.vm.loginStep.challenge.challenge_id).toBe(second)
    expectPending()
  })

  it('после смены сессии до проверки не отправляет прежнюю пару повторно', async () => {
    await start()
    beginLogout()
    await verify()
    expect(apiRequest).toHaveBeenCalledTimes(1)
    expect(page.find('.mail-window').exists()).toBe(false)
    expectPending()
  })

  it('не принимает ответ после смены сессии во время проверки', async () => {
    await start()
    let finish
    apiRequest.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await verify()
    beginLogout()
    finish(response({ token: 'obsolete' }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(page.find('.mail-window').exists()).toBe(false)
    expectPending()
  })

  it('отменяет проверку при уходе с экрана', async () => {
    await start()
    let finish
    apiRequest.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await verify()
    wrapper.unmount()
    expect(apiRequest.mock.calls[1][1].signal.aborted).toBe(true)
    finish(response({ token: 'obsolete' }))
    await vi.advanceTimersByTimeAsync(2000)
    expectPending()
  })

  it.each([null, {}, { token: ' ' }, { login_code: {} }, { token: 'mixed', login_code: { state: 'sent' } }])(
    'отклоняет ответ без явного результата %j', async data => {
      await start(response(data))
      await vi.advanceTimersByTimeAsync(2000)
      expectPending()
      expect(wrapper.get('[data-testid="login-error-message"]').text()).toContain('Не удалось подтвердить вход')
    },
  )

  it('при 429 закрывает окно и продолжает обычную блокировку входа', async () => {
    await start()
    apiRequest.mockResolvedValueOnce(response({}, 429, { 'Retry-After': '22' }))
    await verify()
    expect(page.find('.mail-window').exists()).toBe(false)
    expect(wrapper.vm.loginStep).toBeNull()
    expect(wrapper.get('[data-testid="login-button-submit"]').text()).toBe('0:22')
    expectPending()
  })

  it('при лимите писем не блокирует вход с другой учётной записью', async () => {
    await start(response({}, 429, { 'X-Login-Code-Limit': 'send', 'Retry-After': '67' }))
    expect(wrapper.get('[data-testid="login-error-message"]').text()).toContain('через 67 с.')
    expect(wrapper.get('[data-testid="login-button-submit"]').element.disabled).toBe(false)
    expect(wrapper.get('[data-testid="login-input-password"]').element.value).toBe('')
    expect(localStorage.getItem('loginCooldownUntil')).toBeNull()
    const another = { ...credentials, username: 'other-test-account' }
    await start(prompt({ challenge_id: second }), wrapper, another)
    expect(request(1)).toEqual(another)
    expect(page.get('.mail-window').exists()).toBe(true)
    expectPending()
  })

  it('при лимите повторов не теряет введённый код и сохраняет паузу после неверного ввода', async () => {
    await start(prompt({ resend_after: 0 }))
    await page.get('.digits').setValue('010103')
    apiRequest.mockResolvedValueOnce(response({}, 429, { 'X-Login-Code-Limit': 'send', 'Retry-After': '67' }))
    await page.get('.opts button').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(localStorage.getItem('loginCooldownUntil')).toBeNull()
    expect(page.get('.digits').element.value).toBe('010103')
    expect(page.get('.confirm-btn').element.disabled).toBe(false)
    expect(page.get('#mail-status').text()).toContain('Отправка пока недоступна')
    expect(page.get('[role="timer"]').text()).toContain('1:07')
    expect(page.get('.opts').text()).not.toContain('Отправить ещё раз')
    await vi.advanceTimersByTimeAsync(2000)
    apiRequest.mockResolvedValueOnce(prompt({ state: 'invalid', expires_in: 298, resend_after: 0 }))
    await page.get('.confirm').trigger('submit')
    await vi.advanceTimersByTimeAsync(0)
    expect(request(2)).toEqual({ ...credentials, challenge_id: first, code: '010103' })
    expect(page.get('[role="timer"]').text()).toContain('1:05')
    apiRequest.mockResolvedValueOnce(response({ token: 'verified' }))
    await verify()
    expect(auth.setTokens).toHaveBeenCalledExactlyOnceWith('verified')
  })

  it('сериализует начальный запрос вкладок до разбора ответа, продолжение идёт без очереди', async () => {
    const queues = new Map()
    const locks = vi.fn((name, options, run) => {
      const current = (queues.get(name) || Promise.resolve()).then(run)
      queues.set(name, current)
      return current
    })
    installLocks(locks)
    const neighbor = mountLogin()
    try {
      let finish
      const body = new Promise(resolve => { finish = resolve })
      await start({ ok: true, json: () => body })
      await start(response({}, 401), neighbor, { ...credentials, username: 'other-test-account' })
      expect(apiRequest).toHaveBeenCalledTimes(1)
      expect(locks).toHaveBeenCalledTimes(2)
      expect(locks.mock.calls[0][0]).toBe('buro.login')
      expect(locks.mock.calls[0][1]).toEqual({ signal: apiRequest.mock.calls[0][1].signal })
      finish(prompt().json())
      await vi.advanceTimersByTimeAsync(0)
      expect(apiRequest).toHaveBeenCalledTimes(2)
      expect(request(1).username).toBe('other-test-account')
      apiRequest.mockResolvedValueOnce(prompt({ state: 'invalid' }))
      await verify()
      expect(locks).toHaveBeenCalledTimes(2)
      expect(request(2).challenge_id).toBe(first)
    } finally {
      neighbor.unmount()
    }
  })

  it.each(['смена сессии', 'таймаут'])('не начинает запрос после ожидания Web Locks — %s', async reason => {
    let release
    const wait = new Promise(resolve => { release = resolve })
    const locks = vi.fn((name, options, run) => wait.then(run))
    installLocks(locks)
    await start()
    expect(apiRequest).not.toHaveBeenCalled()
    if (reason === 'смена сессии') beginLogout()
    else {
      await vi.advanceTimersByTimeAsync(10000)
      expect(locks.mock.calls[0][1].signal.aborted).toBe(true)
    }
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(apiRequest).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="login-button-submit"]').element.disabled).toBe(false)
    expectPending()
  })

  it('без Web Locks делает один обычный запрос и показывает окно кода', async () => {
    installLocks(undefined)
    await start()
    expect(apiRequest).toHaveBeenCalledTimes(1)
    expect(request(0)).toEqual(credentials)
    expect(page.get('.mail-window').exists()).toBe(true)
    expectPending()
  })

  it('при сбое отправки оставляет возможность повтора без технических подробностей', async () => {
    await start(prompt({ resend_after: 0 }))
    apiRequest.mockResolvedValueOnce(response({ error: 'SMTP upstream failure' }, 503))
    await page.get('.opts button').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(page.get('#mail-status').text()).toBe('Не удалось отправить код. Повторите попытку.')
    expect(page.text()).not.toContain('SMTP')
    expect(page.get('.opts button').text()).toBe('Отправить ещё раз')
    expectPending()
  })

  it('когда почта отклонила отправку и прежняя попытка закрыта, предлагает начать заново', async () => {
    const error = 'Не удалось отправить код. Повторите вход через минуту. Если письмо не приходит, обратитесь к администратору.'
    await start(prompt({ resend_after: 0 }))
    apiRequest.mockResolvedValueOnce(response({ success: false, error }, 503))
    await page.get('.opts button').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(page.find('.mail-window').exists()).toBe(false)
    expect(wrapper.get('[data-testid="login-error-message"]').text()).toBe(error)
    expect(wrapper.get('[data-testid="login-input-password"]').element.value).toBe('')
    expectPending()
  })
})
