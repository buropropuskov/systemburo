import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ChangePasswordModal from '@/components/ChangePasswordModal.vue'
import { apiRequest } from '@/api/client'
import { changeOwnPassword } from '@/api/users'

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }))
vi.mock('@/api/users', () => ({ changeOwnPassword: vi.fn() }))
const notify = vi.fn()
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }))
vi.mock('@/stores/permissions', () => ({ usePermissionsStore: vi.fn() }))

let wrapper
let policy

function response(data) {
  return { ok: true, json: async () => ({ data }) }
}

async function open(mandatory = false) {
  wrapper = mount(ChangePasswordModal, {
    props: { show: true, mandatory },
    global: {
      stubs: { BaseModal: { template: '<div><slot /><slot name="actions" /></div>' } },
    },
  })
  await flushPromises()
}

const field = name => wrapper.get('[data-testid="cp-' + name + '"] input')
const disabled = () => wrapper.get('[data-testid="cp-submit"]').element.disabled
const rules = () => wrapper.get('[data-testid="cp-rules"]').text()
const nextValue = 'Abcdefgh12'

async function fill() {
  await field('current').setValue('OldValue1')
  await field('new').setValue(nextValue)
  await field('repeat').setValue(nextValue)
}

async function settle() {
  await vi.advanceTimersByTimeAsync(500)
  await flushPromises()
}

function returnToWindow() {
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  policy = { min_length: 8, require_digit: true }
  apiRequest.mockReset().mockImplementation(async () => response(policy))
  changeOwnPassword.mockReset()
  notify.mockClear()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe.each([false, true])('Сверка требований при открытой форме (mandatory=%s)', mandatory => {
  it('при возврате обновляет подсказку и доступность кнопки одним чтением', async () => {
    await open(mandatory)
    await fill()
    await settle()
    expect(disabled()).toBe(false)
    apiRequest.mockClear()
    policy = { min_length: 12, require_digit: true }
    returnToWindow()
    await settle()
    expect(rules()).toContain('Минимум 12 символов')
    expect(disabled()).toBe(true)
    expect(apiRequest).toHaveBeenCalledTimes(1)
    expect(apiRequest).toHaveBeenCalledWith('/settings/password-policy', expect.objectContaining({
      localServerErrors: true, keepDefaultTimeout: true, signal: expect.anything(),
    }))
    expect(field('new').element.value).toBe(nextValue)
    expect(changeOwnPassword).not.toHaveBeenCalled()
  })

  it('после смягчения правил разблокирует совпавшие поля без опроса и автоматической отправки', async () => {
    policy = { min_length: 12 }
    await open(mandatory)
    policy = { min_length: 8 }
    await field('current').setValue('OldValue1')
    await field('new').setValue(nextValue)
    await field('repeat').setValue(nextValue.slice(0, -1))
    await settle()
    expect(apiRequest).toHaveBeenCalledTimes(1)
    await field('repeat').setValue(nextValue)
    expect(disabled()).toBe(true)
    await settle()
    expect(disabled()).toBe(false)
    expect(rules()).toContain('Минимум 8 символов')
    await vi.advanceTimersByTimeAsync(60000)
    expect(apiRequest).toHaveBeenCalledTimes(2)
    expect(changeOwnPassword).not.toHaveBeenCalled()
  })

  it('после 400 уточняет правила без анализа текста отказа и сохраняет все три поля', async () => {
    await open(mandatory)
    await fill()
    await settle()
    apiRequest.mockClear()
    policy = { min_length: 8, require_special: true }
    const message = 'Проверьте введённые данные'
    changeOwnPassword.mockResolvedValue({ ok: false, status: 400, json: async () => ({ message }) })
    await wrapper.get('form').trigger('submit')
    await settle()
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', bold: message }))
    expect(disabled()).toBe(true)
    expect(rules()).toContain('спецсимвол')
    expect(field('current').element.value).toBe('OldValue1')
    expect(field('new').element.value).toBe(nextValue)
    expect(field('repeat').element.value).toBe(nextValue)
    expect(apiRequest).toHaveBeenCalledTimes(1)
    expect(apiRequest.mock.lastCall[1].silent).toBe(true)
    expect(changeOwnPassword).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('changed')).toBeUndefined()
    expect(wrapper.emitted('close')).toBeUndefined()
  })
})

it('после неверного текущего пароля не заменяет ошибку и не сбрасывает последние правила при сбое сверки', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  policy = { min_length: 10 }
  await open()
  await fill()
  await settle()
  apiRequest.mockClear().mockResolvedValueOnce({ ok: false, status: 503 })
  const message = 'Текущий пароль указан неверно'
  changeOwnPassword.mockResolvedValue({ ok: false, status: 400, json: async () => ({ message }) })
  await wrapper.get('form').trigger('submit')
  await settle()
  expect(notify).toHaveBeenCalledTimes(1)
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ bold: message }))
  expect(apiRequest).toHaveBeenCalledTimes(1)
  expect(rules()).toContain('Минимум 10 символов')
  expect(disabled()).toBe(false)
  expect(field('new').element.value).toBe(nextValue)
})

it('игнорирует ответ прежнего окна и не читает правила в закрытом окне', async () => {
  let release
  apiRequest.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  await open()
  returnToWindow()
  await wrapper.setProps({ show: false })
  window.dispatchEvent(new Event('focus'))
  await settle()
  expect(apiRequest).toHaveBeenCalledTimes(1)
  policy = { min_length: 12 }
  await wrapper.setProps({ show: true })
  await flushPromises()
  release(response({ min_length: 8 }))
  await settle()
  expect(rules()).toContain('Минимум 12 символов')
  expect(apiRequest).toHaveBeenCalledTimes(2)
})

it('отменяет отложенную сверку при закрытии или уничтожении окна', async () => {
  await open()
  await fill()
  await wrapper.setProps({ show: false })
  await settle()
  await wrapper.setProps({ show: true })
  await fill()
  wrapper.unmount()
  wrapper = null
  returnToWindow()
  await settle()
  expect(apiRequest).toHaveBeenCalledTimes(2)
})

function pendingChange() {
  let release
  changeOwnPassword.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  const sent = wrapper.vm.submit()
  return async () => {
    release({ ok: false, status: 400, json: async () => ({ message: 'Отказ' }) })
    await sent
    await flushPromises()
  }
}

it('поздний отказ не отменяет чтение правил повторно открытого окна', async () => {
  await open()
  await fill()
  const finish = pendingChange()
  await wrapper.setProps({ show: false })
  let release
  apiRequest.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  await wrapper.setProps({ show: true })
  const { signal } = apiRequest.mock.lastCall[1]
  await finish()
  release(response({ min_length: 12 }))
  await settle()
  expect(signal.aborted).toBe(false)
  expect(apiRequest).toHaveBeenCalledTimes(2)
  expect(rules()).toContain('Минимум 12 символов')
})

it('поздний отказ после уничтожения окна не запускает фоновое чтение', async () => {
  await open(true)
  await fill()
  const finish = pendingChange()
  wrapper.unmount()
  wrapper = null
  await finish()
  expect(apiRequest).toHaveBeenCalledTimes(1)
})

it('завершение прежней отправки не разрешает дубль текущей', async () => {
  await open()
  await fill()
  const finishFirst = pendingChange()
  await wrapper.setProps({ show: false })
  await wrapper.setProps({ show: true })
  await flushPromises()
  await fill()
  const finishSecond = pendingChange()
  await finishFirst()
  expect(disabled()).toBe(true)
  await wrapper.get('form').trigger('submit')
  expect(changeOwnPassword).toHaveBeenCalledTimes(2)
  await finishSecond()
  expect(disabled()).toBe(false)
})

it('только фоновое чтение не должно повторяться при 429 и показывать лишнее уведомление', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  policy = { min_length: 12 }
  await open()
  expect(apiRequest.mock.lastCall[1].silent).not.toBe(true)
  apiRequest.mockResolvedValueOnce({ ok: false, status: 429 })
  returnToWindow()
  await settle()
  expect(apiRequest.mock.lastCall[1].silent).toBe(true)
  expect(apiRequest.mock.lastCall[1].silent403).not.toBe(true)
  expect(rules()).toContain('Минимум 12 символов')
  expect(notify).not.toHaveBeenCalled()
})
