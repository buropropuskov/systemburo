import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import UserControl from '@/components/UserControl.vue'
import { apiRequest } from '@/api/client'

import { useDeletionsStore } from '@/stores/deletions'
import { useAuthStore } from '@/stores/auth'
import { removeLegacyUserDraft } from '@/utils/removeLegacyUserDraft'

vi.mock('@/api/settings', () => ({
  getPasswordPolicy: vi.fn().mockResolvedValue({
    min_length: 8,
    require_letter: true,
    require_uppercase: false,
    require_lowercase: false,
    require_digit: true,
    require_special: false,
  }),
}))

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn().mockResolvedValue({
    ok: true,
    json: vi.fn().mockResolvedValue([]),
  }),
}))

vi.mock('@/api/onboarding', () => ({
  resetOnboardingForUser: vi.fn().mockResolvedValue({}),
}))

vi.mock('@/utils/notificationSound', () => ({
  playPreset: vi.fn(),
}))

function mountUserControl() {
  return mount(UserControl, {
    props: { allUsers: [] },
    global: {
      mocks: {
        $bus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() },
        $router: { push: vi.fn(), replace: vi.fn().mockResolvedValue(undefined) },
        $route: { path: '/admin/users', params: {} },
      },
    },
  })
}

const key = 'newUserDraft'
const token = (sid, user_id, seq = 0) => 'ui.' + btoa(JSON.stringify({ sid, user_id, seq })) + '.test'

describe('Создание пользователя в пределах открытого окна', () => {
  let wrapper
  beforeEach(async () => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    apiRequest.mockClear()
    wrapper = mountUserControl()
    await flushPromises()
  })
  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('удаляет только устаревшую запись без чтения и допускает повторный запуск', () => {
    localStorage.setItem(key, 'legacy')
    localStorage.setItem('theme', 'light')
    const get = vi.spyOn(Storage.prototype, 'getItem')
    removeLegacyUserDraft()
    removeLegacyUserDraft()
    expect(get).not.toHaveBeenCalledWith(key)
    expect(localStorage.getItem(key)).toBeNull()
    expect(localStorage.getItem('theme')).toBe('light')
  })

  it('запрет хранения не мешает старту и открытию пустой формы', () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked') })
    expect(removeLegacyUserDraft).not.toThrow()
    wrapper.vm.openCreateModal()
    expect(wrapper.vm.newUser.password).toBe('')
  })

  it('ввод, выбор справочников и отмена не сохраняют карточку', async () => {
    localStorage.setItem(key, JSON.stringify({ username: 'prior' }))
    const get = vi.spyOn(Storage.prototype, 'getItem')
    const put = vi.spyOn(Storage.prototype, 'setItem')
    const vm = wrapper.vm
    vm.openCreateModal()
    await nextTick()
    expect(vm.newUser.username).toBe('')
    const marker = 'input-marker'
    const input = document.querySelector('.user-create-modal .password-input__field')
    input.value = marker
    input.dispatchEvent(new Event('input', { bubbles: true }))
    vm.onSelectNewUserType(1)
    vm.onSelectNewUserOrg(1)
    vm.onSelectNewUserCompany(1)
    expect(vm.newUser.password).toBe(marker)
    document.querySelector('.user-create-modal .modal-btn--cancel').click()
    await nextTick()
    expect(vm.newUser.password).toBe('')
    vm.openCreateModal()
    expect(vm.newUser.organization_id).toBeNull()
    expect(get).not.toHaveBeenCalledWith(key)
    expect(put).not.toHaveBeenCalledWith(key, expect.anything())
    expect(put.mock.calls.some(([, value]) => String(value).includes(marker))).toBe(false)
  })

  it.each([token('two', 1), token('two', 2), null])('сбрасывает форму при смене сеанса %s', (next) => {
    const auth = useAuthStore()
    auth.token = token('one', 1)
    wrapper.vm.openCreateModal()
    wrapper.vm.newUser.username = 'pending'
    auth.token = token('one', 1, 1)
    expect(wrapper.vm.newUser.username).toBe('pending')
    auth.token = next
    expect(wrapper.vm.showCreateModal).toBe(false)
    expect(wrapper.vm.newUser.username).toBe('')
  })

  it('уход со страницы очищает форму до возврата из кеша', () => {
    wrapper.vm.openCreateModal()
    wrapper.vm.newUser.username = 'pending'
    window.dispatchEvent(new Event('pagehide'))
    expect(wrapper.vm.showCreateModal).toBe(false)
    expect(wrapper.vm.newUser.username).toBe('')
  })

  function fill() {
    wrapper.vm.openCreateModal()
    Object.assign(wrapper.vm.newUser, {
      username: 'pending', type_id: 1, organization_id: 1, email: 'test@example.org',
    })
  }

  it('после отказа можно исправить данные, успех очищает форму', async () => {
    fill()
    apiRequest.mockResolvedValueOnce({ ok: false, json: async () => ({ message: 'Повторите ввод' }) })
    await wrapper.vm.createUser()
    expect(wrapper.vm.newUser.username).toBe('pending')
    expect(wrapper.vm.showCreateModal).toBe(true)
    await wrapper.vm.createUser()
    expect(wrapper.vm.newUser.email).toBe('')
    expect(wrapper.vm.showCreateModal).toBe(false)
    await flushPromises()
  })

  it('ограничивает ожидание ответа и сохраняет ввод при обрыве связи', async () => {
    fill()
    const notify = vi.spyOn(useDeletionsStore(), 'notify').mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      apiRequest.mockImplementationOnce((_, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }))
      const pending = wrapper.vm.createUser()
      const request = wrapper.vm.createRequest
      await vi.advanceTimersByTimeAsync(29_999)
      expect(request.signal.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(request.signal.aborted).toBe(true)
      await pending
      expect(wrapper.vm.createRequest).toBeNull()
      expect(wrapper.vm.newUser.username).toBe('pending')
      expect(wrapper.vm.showCreateModal).toBe(true)
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({
        prefix: expect.stringContaining('проверьте список пользователей'),
      }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('ответ старой формы не закрывает новое окно', async () => {
    fill()
    let reply
    apiRequest.mockReturnValueOnce(new Promise(resolve => { reply = resolve }))
    const pending = wrapper.vm.createUser()
    const { signal } = apiRequest.mock.calls.find(([url, opts]) => url === '/users' && opts?.method === 'POST')[1]
    expect(signal.aborted).toBe(false)
    wrapper.vm.closeCreateModal()
    expect(signal.aborted).toBe(true)
    wrapper.vm.openCreateModal()
    wrapper.vm.newUser.username = 'second'
    reply({ ok: true })
    await pending
    expect(wrapper.vm.showCreateModal).toBe(true)
    expect(wrapper.vm.newUser.username).toBe('second')
  })
})
