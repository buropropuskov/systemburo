import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import UserControl from '@/components/UserControl.vue'

vi.mock('@/api/settings', () => ({
  getPasswordPolicy: vi.fn().mockResolvedValue({
    min_length: 8, require_letter: true, require_digit: true,
  }),
}))

const apiRequest = vi.fn()
vi.mock('@/api/client', () => ({ apiRequest: (...args) => apiRequest(...args) }))
vi.mock('@/api/onboarding', () => ({ resetOnboardingForUser: vi.fn().mockResolvedValue({}) }))
vi.mock('@/utils/notificationSound', () => ({ playPreset: vi.fn() }))

const notify = vi.fn()
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }))

const user = { username: 'ivanov', is_active: true, email: 'ivanov@example.org' }

function mountUserControl() {
  return mount(UserControl, {
    props: { allUsers: [user] },
    global: { stubs: { teleport: true } },
  })
}

describe('UserControl: смена пароля с отправкой письмом', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    apiRequest.mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue([]) })
  })

  it('сообщает о постановке письма в очередь после подтверждения', async () => {
    const wrapper = mountUserControl()
    await flushPromises()

    apiRequest.mockResolvedValueOnce({ ok: true, json: async () => 'Password rotated' })
    await wrapper.vm.rotateUserPassword(user)
    await flushPromises()

    const calls = apiRequest.mock.calls.filter(([path]) => path === '/users/ivanov/rotate-password')
    expect(calls).toHaveLength(1)
    expect(calls[0][1]).toMatchObject({ method: 'POST' })
    expect(notify).toHaveBeenCalledWith({ bold: 'Пароль изменён, письмо поставлено в очередь' })
  })

  it('не подтверждает постановку, если клиент вернул ошибку внутри ответа 200', async () => {
    const wrapper = mountUserControl()
    await flushPromises()
    apiRequest.mockResolvedValueOnce({ ok: true, json: async () => ({ message: 'Отказ' }) })
    await wrapper.vm.rotateUserPassword(user)
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', bold: 'Отказ' }))
  })

  it('не раскрывает причину отсутствия адреса при скрытых контактах', async () => {
    const wrapper = mountUserControl()
    await flushPromises()
    apiRequest.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ message: 'Нет адреса' }) })
    await wrapper.vm.rotateUserPassword({ ...user, pd_hidden: true, email: null })
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', bold: 'проверьте возможность отправки письма' }))
  })

  it('не показывает пароль в интерфейсе', async () => {
    const wrapper = mountUserControl()
    await flushPromises()
    apiRequest.mockResolvedValueOnce({ ok: true, json: async () => 'Password rotated' })

    await wrapper.vm.rotateUserPassword(user)
    await flushPromises()

    // Пароль уходит владельцу учётной записи, а не тому, кто нажал кнопку:
    // в уведомлении его быть не должно.
    const messages = notify.mock.calls.map(([arg]) => JSON.stringify(arg)).join(' ')
    expect(messages).not.toMatch(/пароль:/i)
  })

  it('отказ сервера показывается текстом', async () => {
    apiRequest.mockImplementation((path) => {
      if (path === '/users/ivanov/rotate-password') {
        return Promise.resolve({
          ok: false,
          json: vi.fn().mockResolvedValue({ message: 'у работника не указан адрес почты' }),
        })
      }
      return Promise.resolve({ ok: true, json: vi.fn().mockResolvedValue([]) })
    })
    const wrapper = mountUserControl()
    await flushPromises()

    await wrapper.vm.rotateUserPassword(user)
    await flushPromises()

    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      bold: 'у работника не указан адрес почты',
      type: 'error',
    }))
  })
})
