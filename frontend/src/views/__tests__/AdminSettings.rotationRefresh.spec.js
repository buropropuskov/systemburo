import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AdminSettings from '../AdminSettings.vue'

vi.mock('@/router', () => ({ default: { currentRoute: { value: { path: '/admin/settings' } }, push: vi.fn() } }))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ token: true, userPayload: { user_id: 1, sid: 'fixture' } }),
}))
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }))

const statusPath = '/api/settings/password-rotation/status'
const read = 'GET ' + statusPath
const action = '[data-testid="rotation-run-button"]'
const nextRun = '2028-03-01T04:00:00+03:00'
const success = data => Response.json({ success: true, data })
const unavailable = () => Response.json({ success: false, error: 'Нет сведений' }, { status: 503 })
const statusResponse = vi.fn()

let wrapper, settings, requests, unexpected
const block = () => wrapper.get('[data-testid="rotation-status"]')
const text = () => block().text().replace(/\s+/g, ' ')
const writes = () => requests.filter(item => item.startsWith('PUT '))

function status(overrides = {}) {
  const days = Number(settings['password.rotation_days'])
  return success({
    enabled: settings['password.rotation_enabled'] === 'true',
    rotation_days: days,
    next_run_at: nextRun,
    expired: days === 90 ? 0 : 1,
    expiring_soon: 2,
    eligible: 12,
    without_email: 3,
    mail_configured: true,
    ...overrides,
  })
}

// Сохраняем настоящий клиент, обработку конверта и сериализацию настроек.
// Все HTTP-запросы заканчиваются здесь, включая неожиданные попытки рассылки.
async function respond(url, { method = 'GET', body } = {}) {
  const path = new URL(url, 'https://example.invalid').pathname
  const request = method + ' ' + path
  requests.push(request)
  if (request === 'GET /api/settings') {
    return success(Object.entries(settings).map(([key, value]) => ({ key, value })))
  }
  if (request === read) return statusResponse()
  if (method === 'PUT' && path.startsWith('/api/settings/password.')) {
    const key = path.slice('/api/settings/'.length)
    const { value } = JSON.parse(body)
    settings[key] = value
    return success({ key, value })
  }
  unexpected.push(request)
  throw new Error('Незапланированный запрос')
}

function delayNextStatus() {
  let finish
  statusResponse.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  return finish
}

async function section(label) {
  const item = wrapper.findAll('nav [role="button"]').find(node => node.text() === label)
  await item.trigger('click')
  await flushPromises()
}

async function openSecurity() {
  wrapper = mount(AdminSettings, {
    global: {
      stubs: {
        teleport: true, WorkScheduleTab: true, SessionPolicySettings: true, BaseDropdown: true,
        SkeletonTransition: { template: '<div><slot /></div>' },
      },
    },
  })
  await flushPromises()
  await section('Безопасность')
  expect(requests.filter(item => item === read)).toHaveLength(1)
}

async function save() {
  const before = requests.length
  const button = wrapper.findAll('.settings-section button').find(node => node.text() === 'Сохранить')
  await button.trigger('click')
  await flushPromises()
  expect(writes()).toHaveLength(10)
  expect(requests.slice(before)).toEqual([...writes(), read])
}

function expectUnavailable() {
  expect(wrapper.find(action).exists()).toBe(false)
  expect(text()).not.toMatch(/Почта не настроена|с истёкшим сроком:|вышел у работников:|с почтой:|\d{2}\.\d{2}\.\d{4}/i)
}

function expectExpired(count) {
  const match = text().match(/(?:ист[её]кшим сроком|вышел у работников):\s*(\d+)/i)
  expect(match?.[1]).toBe(String(count))
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(Date.parse(nextRun) - 1000))
  settings = {
    'password.min_length': '8',
    'password.rotation_enabled': 'true',
    'password.rotation_days': '90',
    'password.rotation_notify_days_before': '7',
    'password.force_change_on_next_login': 'true',
  }
  requests = []
  unexpected = []
  statusResponse.mockReset().mockImplementation(() => status())
  vi.stubGlobal('fetch', respond)
})

afterEach(() => {
  wrapper?.unmount()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  expect(unexpected).toEqual([])
})

describe('AdminSettings — обновление сведений о сроках паролей', () => {
  it('после отключения показывает фактический режим и числа без даты из ответа', async () => {
    await openSecurity()
    expect(text()).toMatch(/\d{2}\.\d{2}\.\d{4}/)
    await wrapper.get('[data-testid="rotation-toggle"]').trigger('click')
    expect(text()).toMatch(/\d{2}\.\d{2}\.\d{4}/)
    await save()
    expect(settings['password.rotation_enabled']).toBe('false')
    expect(text()).toMatch(/плановая проверка отключена/i)
    expect(text()).not.toMatch(/\d{2}\.\d{2}\.\d{4}/)
    expect(text()).toContain('12')
    expectExpired(0)
  })

  it('после записи 30 вместо 90 суток скрывает старый статус до нового GET', async () => {
    await openSecurity()
    expectExpired(0)
    expect(wrapper.get(action).isVisible()).toBe(true)
    const finish = delayNextStatus()
    await wrapper.get('#pw-rotation-days').setValue('30')
    await save()
    expect(settings['password.rotation_days']).toBe('30')
    expect(text()).toMatch(/загружаем сведения/i)
    expectUnavailable()
    finish(status())
    await flushPromises()
    expectExpired(1)
    expect(wrapper.get(action).isVisible()).toBe(true)
  })

  it('при частичной записи уточняет статус, не повторяет запись и сохраняет введённый срок', async () => {
    await openSecurity()
    await wrapper.get('#pw-rotation-days').setValue('30')
    const before = requests.length
    const failed = 'PUT /api/settings/password.rotation_notify_days_before'
    vi.stubGlobal('fetch', (url, opts = {}) => {
      if (opts.method + ' ' + url === failed) {
        requests.push(failed)
        return Promise.resolve(Response.json({ success: false, error: 'Ошибка записи' }, { status: 400 }))
      }
      return respond(url, opts)
    })
    const button = wrapper.findAll('.settings-section button').find(node => node.text() === 'Сохранить')
    await button.trigger('click')
    await flushPromises()
    expect(settings['password.rotation_days']).toBe('30')
    expect(requests.slice(before).slice(-2)).toEqual([failed, read])
    expect(writes()).toHaveLength(9)
    expect(new Set(writes()).size).toBe(9)
    expect(wrapper.get('#pw-rotation-days').element.value).toBe('30')
    expectExpired(1)
    expect(text()).not.toMatch(/настройки сохранены/i)
  })

  it.each([
    { title: 'при открытии', saved: false },
    { title: 'после успешной записи', saved: true },
  ])('сбой GET $title — повтор только читает статус', async ({ saved }) => {
    if (!saved) statusResponse.mockImplementationOnce(unavailable)
    await openSecurity()
    if (saved) {
      statusResponse.mockImplementationOnce(unavailable)
      await wrapper.get('#pw-rotation-days').setValue('30')
      await save()
      expect(settings['password.rotation_days']).toBe('30')
    }
    expectUnavailable()
    expect(text()).toMatch(/не удалось (загрузить|обновить) сведения/i)
    expect(/настройки сохранены/i.test(text())).toBe(saved)

    const finish = delayNextStatus()
    const before = requests.length
    const retry = block().findAll('button').find(node => node.text() === 'Повторить загрузку')
    await retry.trigger('click')
    await flushPromises()
    expectUnavailable()
    expect(text()).toMatch(/загружаем сведения/i)
    finish(status())
    await flushPromises()
    expect(requests.slice(before)).toEqual([read])
    expectExpired(saved ? 1 : 0)
    expect(wrapper.get(action).isVisible()).toBe(true)
    expect(text()).not.toContain('Повторить загрузку')
  })

  it('поздний успех не возвращает массовое действие после более свежего отказа', async () => {
    const finish = delayNextStatus()
    await openSecurity()
    await section('Загрузка файлов')
    statusResponse.mockImplementationOnce(unavailable)
    await section('Безопасность')
    expect(text()).toContain('Повторить загрузку')
    finish(status({ mail_configured: true }))
    await flushPromises()
    expectUnavailable()
    expect(text()).toContain('Повторить загрузку')
  })

  it.each([
    { title: 'успех', failed: false },
    { title: 'ошибка', failed: true },
  ])('поздний ответ первого открытия ($title) не заменяет свежие сведения', async ({ failed }) => {
    const finish = delayNextStatus()
    await openSecurity()
    expectUnavailable()
    await section('Загрузка файлов')
    await section('Безопасность')
    expect(requests.filter(item => item === read)).toHaveLength(2)
    expectExpired(0)
    const current = text()
    finish(failed ? unavailable() : status({ expired: 9, enabled: false, mail_configured: false }))
    await flushPromises()
    expect(text()).toBe(current)
    expect(wrapper.get(action).isVisible()).toBe(true)
  })
})
