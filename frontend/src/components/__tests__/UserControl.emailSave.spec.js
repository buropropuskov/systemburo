import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import UserControlView from '@/views/admin/UserControlView.vue'
import { apiRequest } from '@/api/client'

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }))
vi.mock('@/api/settings', () => ({
  getPasswordPolicy: vi.fn().mockResolvedValue({ min_length: 8, require_letter: true, require_digit: true }),
}))
vi.mock('@/api/onboarding', () => ({ resetOnboardingForUser: vi.fn() }))
vi.mock('@/utils/notificationSound', () => ({ playPreset: vi.fn() }))
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }))

const first = { id: 1, username: 'alpha', is_active: true, email: 'old@example.org' }
const second = { id: 2, username: 'beta', is_active: true, email: 'second@example.org' }
const draft = 'new@example.org'
const list = '/users/all?include_archived=true'
const put = 'PUT /users/alpha/info'
const get = 'GET ' + list
const saved = 'User info updated successfully'
const reply = (data, status = 200) => ({ status, ok: status === 200, json: async () => data })
const requests = () => apiRequest.mock.calls.map(([url, opts]) => (opts?.method || 'GET') + ' ' + url)

let wrapper
const card = () => wrapper.get('.user-edit-modal')
const email = () => card().get('input[type="email"]')
const password = () => card().get('input[placeholder="Новый пароль"]')
const manual = () => card().get('button[aria-label="Сохранить пароль"]')
const rotate = () => card().get('[data-testid="user-rotate-password"]')
const enter = () => password().trigger('keyup', { key: 'Enter' })

async function open(user) {
  await wrapper.get('.user-login[title="@' + user.username + '"]').trigger('click')
  await flushPromises()
  expect(card().get('.modal-subtitle strong').text()).toBe(user.username)
  await password().setValue('x'.repeat(10) + '1')
}

async function switchTo(user) {
  await card().get('[data-testid="modal-button-close"]').trigger('click')
  await open(user)
}

async function edit(value = draft) {
  // setValue вызывает и change. Здесь нужно проверить ввод до начала записи.
  email().element.value = value
  await email().trigger('input')
}

async function save() {
  await email().trigger('change')
  await flushPromises()
}

async function loseResponse() {
  apiRequest.mockRejectedValueOnce(new TypeError('Нет ответа'))
  await edit()
  await save()
  expect(requests()).toEqual([put])
}

async function verifyEmail() {
  const button = card().findAll('button').find(node => node.text() === 'Сверить почту')
  expect(button).toBeDefined()
  await button.trigger('click')
  await flushPromises()
  expect(requests()).toEqual([put, get])
}

function delayNextResponse() {
  let finish
  apiRequest.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  return finish
}

function expectEnabled() {
  expect(manual().element.disabled).toBe(false)
  expect(rotate().element.disabled).toBe(false)
}

async function expectBlocked(expectedRequests) {
  expect(password().element.value).not.toBe('')
  expect(manual().element.disabled).toBe(true)
  expect(rotate().element.disabled).toBe(true)
  manual().element.click()
  rotate().element.click()
  await enter()
  await flushPromises()
  expect(requests()).toEqual(expectedRequests)
}

describe('UserControl — подтверждение почты перед сменой пароля', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    apiRequest.mockReset().mockImplementation(async path => {
      if (path === list) return reply([{ ...first }, { ...second }])
      if (path === '/users/me') return reply({ id: 3, username: 'operator' })
      return reply([])
    })
    wrapper = mount(UserControlView, {
      attachTo: document.body,
      global: { stubs: { teleport: true }, mocks: { $route: { path: '/admin/users', query: {} } } },
    })
    await flushPromises()
    await open(first)
    expectEnabled()
    apiRequest.mockClear()
  })

  afterEach(() => wrapper?.unmount())

  it.each([
    ['вручную', manual, 'PUT /users/alpha/password', 'Password updated successfully'],
    ['письмом', rotate, 'POST /users/alpha/rotate-password', 'Password rotated'],
  ])('смена %s доступна после подтверждения PUT без дополнительного GET', async (_, action, path, body) => {
    await edit()
    await expectBlocked([])
    const finish = delayNextResponse()
    await save()
    await expectBlocked([put])
    expect(JSON.parse(apiRequest.mock.calls[0][1].body).email).toBe(draft)
    finish(reply(saved))
    await flushPromises()
    expect(requests()).toEqual([put])
    expectEnabled()
    apiRequest.mockResolvedValueOnce(reply(body))
    await action().trigger('click')
    await flushPromises()
    // После ручной смены пароля список обновляется штатно.
    expect(requests().filter(req => req !== get)).toEqual([put, path])
  })

  it('после отказа сохраняет редактируемый адрес и ждёт успешного исправления', async () => {
    apiRequest.mockResolvedValueOnce(reply({ message: 'Адрес отклонён' }, 400))
    await edit()
    await save()
    await expectBlocked([put])
    await switchTo(first)
    expect(email().element.value).toBe(draft)
    expect(email().element.disabled || email().element.readOnly).toBe(false)
    await expectBlocked([put])
    apiRequest.mockResolvedValueOnce(reply(saved))
    await edit('corrected@example.org')
    await save()
    expect(requests()).toEqual([put, put])
    expect(JSON.parse(apiRequest.mock.calls[1][1].body).email).toBe('corrected@example.org')
    expectEnabled()
  })

  it('после потери ответа сверяет только чтением и разрешает Enter при совпадении', async () => {
    await loseResponse()
    await expectBlocked([put])
    apiRequest.mockResolvedValueOnce(reply([{ ...first, email: draft }, second]))
    await verifyEmail()
    expectEnabled()
    apiRequest.mockResolvedValueOnce(reply('Password updated successfully'))
    await enter()
    await flushPromises()
    expect(requests().filter(req => req !== get)).toEqual([put, 'PUT /users/alpha/password'])
  })

  it('после потери ответа скрытие почты при сверке не разрешает смену пароля', async () => {
    await loseResponse()
    apiRequest.mockResolvedValueOnce(reply([{ ...first, pd_hidden: true, email: null }, second]))
    await verifyEmail()
    expect(email().element.value).toBe('')
    expect(email().element.disabled).toBe(true)
    await expectBlocked([put, get])
    await switchTo(first)
    await expectBlocked([put, get])
  })

  it.each(['PUT', 'GET'])('поздний %s не затрагивает ввод и блокировку другой карточки', async method => {
    const checking = method === 'GET'
    if (checking) await loseResponse()
    else await edit()
    const finish = delayNextResponse()
    if (checking) await verifyEmail()
    else await save()
    await expectBlocked(checking ? [put, get] : [put])
    await switchTo(second)
    expectEnabled()
    email().element.focus()
    await edit('pending@example.org')
    finish(reply(checking ? [{ ...first, email: draft }, second] : saved))
    await flushPromises()
    expect(document.activeElement).toBe(email().element)
    expect(email().element.value).toBe('pending@example.org')
    await expectBlocked(checking ? [put, get] : [put])
  })

  it('предыдущее обновление списка сохраняет подтверждённую почту и возвращает свежую роль', async () => {
    const finish = delayNextResponse()
    const reading = wrapper.vm.fetchAllUsers()
    await edit()
    apiRequest.mockResolvedValueOnce(reply(saved))
    await save()
    finish(reply([{ ...first, role_id: 7 }, second]))
    await reading
    await flushPromises()
    expect(email().element.value).toBe(draft)
    expect(wrapper.vm.allUsers[0].role_id).toBe(7)
    expectEnabled()
  })

  it('поздний список не возвращает скрытый адрес, после нового открытия доступа доступна сверка', async () => {
    await loseResponse()
    const finish = delayNextResponse()
    const reading = wrapper.vm.fetchAllUsers()
    apiRequest.mockResolvedValueOnce(reply([{ ...first, pd_hidden: true, email: null }, second]))
    await card().findAll('button').find(node => node.text() === 'Сверить почту').trigger('click')
    await flushPromises()
    finish(reply([first, second]))
    await reading
    await flushPromises()
    expect(email().element.value).toBe('')
    expect(email().element.disabled).toBe(true)
    await expectBlocked([put, get, get])

    await wrapper.vm.fetchAllUsers()
    await flushPromises()
    expect(email().element.value).toBe(first.email)
    await expectBlocked([put, get, get, get])
    await card().findAll('button').find(node => node.text() === 'Сверить почту').trigger('click')
    await flushPromises()
    expect(requests()).toEqual([put, get, get, get, get])
    expectEnabled()
  })

  it.each([['неожиданный ответ'], [{ message: 'Отказ' }]])('не считает ответ 200 без подтверждения успехом', async body => {
    await edit()
    apiRequest.mockResolvedValueOnce(reply(body))
    await save()
    await expectBlocked([put])
    expect(card().text()).toContain('Сверить почту')
  })
})
