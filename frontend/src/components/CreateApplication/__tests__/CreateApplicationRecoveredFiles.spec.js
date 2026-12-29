import { createHash } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import CreateApplication from '../CreateApplication.vue'
import TextConstructor from '@/components/TextConstructor.vue'

vi.mock('@/router', () => ({
  default: { push: vi.fn(), currentRoute: { value: { path: '/new-application' } } },
}))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ token: true, userPayload: { user_id: 7, sid: 'fixture' }, userId: 7, isAuthenticated: true }),
}))
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }))
vi.mock('@/stores/permissions', () => ({ usePermissionsStore: () => ({ hasPermission: () => false }) }))

// В jsdom без свойства inert Vue оставляет атрибут inert="false" после разблокировки.
const polyfillInert = !('inert' in HTMLElement.prototype)
if (polyfillInert) {
  Object.defineProperty(HTMLElement.prototype, 'inert', {
    configurable: true,
    get() { return this.hasAttribute('inert') },
    set(value) { this.toggleAttribute('inert', Boolean(value)) },
  })
}
afterAll(() => {
  if (polyfillInert) delete HTMLElement.prototype.inert
})

const fixed = Date.UTC(2030, 6, 1, 7)
const submit = '[data-testid="create-app-button-submit"]'
const consent = '[data-testid="create-app-consent-checkbox"]'
const accepted = '[data-testid="create-app-accepted-changes"]'
const start = '[data-testid="create-app-start-new"]'
const fileRow = '[data-testid="app-files-item"]'
const real = [
  'TextConstructor', 'ApplicationFilesUpload', 'ApplicationConfirmation',
  'ApplicationSuccessModal', 'SubmittedApplicationChanges',
]
const stubs = Object.fromEntries(Object.keys(CreateApplication.components)
  .filter(name => !real.includes(name)).map(name => [name, true]))

const ok = data => Response.json({ success: true, data })
const referenceData = {
  '/api/user-data': { organization: 'Учебный отдел', first_name: 'Инициатор', phone: '9000000000' },
  '/api/settings/upload': {
    application_files: {
      max_count: 10, max_file_bytes: 10485760, max_total_bytes: 52428800, accepted_mime_types: ['application/pdf'],
    },
  },
  '/api/applications/files/drafts': {
    items: [],
    usage: { saved_count: 0, saved_bytes: 0, reserved_count: 0, reserved_bytes: 0 },
    limits: { max_count: 50, max_bytes: 209715200 },
  },
  '/api/attachments/1/field-config': { base: [], custom: [] },
  '/api/consents/gate': {
    policy: { publication_id: 1, version: 1, hash: 'a'.repeat(64), text: 'Учебный документ' },
  },
  '/api/unload-places': [{ id: 5, name: 'Учебное место' }],
  '/api/application-approvers/recipients': [],
  '/api/license-plate-formats': [],
  '/api/system-tables': [],
}

let wrapper, host, calls, uploads, submissions, lookups, unknownOnce, unexpected
const lost = new TypeError('Ответ на первую подачу потерян')

// Настоящие клиент и сервис команд. На границе fetch фиксируем порядок и содержимое запросов.
async function respond(url, { method = 'GET', body } = {}) {
  const path = url.split('?')[0]
  if (method === 'GET' && Object.hasOwn(referenceData, path)) return ok(referenceData[path])
  if (method === 'POST' && path === '/api/applications/files') {
    calls.push('upload')
    const files = body.getAll('files')
    uploads.push(...files)
    const id = 16 + uploads.length
    return ok(files.map(file => ({ id, file_name: file.name, file_size: file.size, mime_type: file.type })))
  }
  if (method === 'POST' && path === '/api/applications/submit-complete-application') {
    calls.push('submit')
    submissions.push(JSON.parse(body))
    if (submissions.length === 1) throw lost
    return ok({ application_id: 2, application_number: 'TEST-2' })
  }
  if (method === 'POST' && path === '/api/applications/operations/status') {
    calls.push('status')
    lookups.push(JSON.parse(body))
    if (unknownOnce && lookups.length === 1) return ok({ state: 'unknown' })
    return ok({ state: 'committed', result: { application_id: 1, application_number: 'TEST-1' } })
  }
  unexpected.push(method + ' ' + path)
  throw new Error('Незапланированный запрос')
}

function successNumber() {
  return document.querySelector('.application-number .number')?.textContent.trim()
}

async function editMessage(text) {
  const control = wrapper.getComponent(TextConstructor)
  control.vm.editor.commands.setContent('<p>' + text + '</p>', { emitUpdate: true })
  await flushPromises()
  expect(control.props('modelValue')).toBe('<p>' + text + '</p>')
}

async function pickFile(content) {
  const file = new File(['%PDF-1.4\n' + content + '\n%%EOF'], 'sample.pdf', {
    type: 'application/pdf', lastModified: fixed,
  })
  const input = wrapper.get('input.app-files__input')
  expect(input.element.disabled).toBe(false)
  Object.defineProperty(input.element, 'files', { configurable: true, value: [file] })
  await input.trigger('change')
  await flushPromises()
  expect(wrapper.get('[data-testid="app-files-count"]').text()).toContain('Локально 1')
  return file
}

async function confirmData() {
  const input = wrapper.get(consent).element
  expect(input.checked).toBe(false)
  input.click()
  await flushPromises()
  expect(input.checked).toBe(true)
}

async function clickSubmit() {
  const button = wrapper.get(submit)
  expect(button.element.disabled).toBe(false)
  expect(button.element.closest('[inert]')).toBeNull()
  button.element.click()
  await nextTick()
  expect(button.element.disabled).toBe(true)
  await vi.waitFor(() => {
    expect(wrapper.find('[data-testid="create-app-submit-progress"]').exists()).toBe(false)
  }, { interval: 10, timeout: 2500 })
  await flushPromises()
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(fixed)
  let nonce = 0
  vi.stubGlobal('crypto', {
    subtle: { digest: async (_, bytes) => createHash('sha256').update(bytes).digest() },
    getRandomValues: bytes => bytes.fill(++nonce),
  })
  setActivePinia(createPinia())
  calls = []
  uploads = []
  submissions = []
  lookups = []
  unexpected = []
  unknownOnce = false
  vi.stubGlobal('fetch', respond)
  const log = console.error
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    if (!args.includes(lost)) log(...args)
  })
  host = document.body.appendChild(document.createElement('div'))
  wrapper = mount(CreateApplication, { attachTo: host, global: { stubs } })
  await flushPromises()

  // Заполняем одну строку ТМЦ без окон привязки к справочникам.
  await wrapper.vm.handleAttachmentAdded({
    id: 1, template_id: 1, local_id: 'goods', attachment_type: 'items', name: 'goods', display_name: 'Ввоз ТМЦ',
  })
  await flushPromises()
  wrapper.vm.handleItemAdded({ itemName: 'Кабель', quantity: 1 })
  wrapper.vm.onApplicationUnloadPlacesChange([5])
  Object.assign(wrapper.vm.attachmentDatesByAttachment.goods, {
    isOneDay: true, singleDate: '02.07.2030', startTime: '09:00', endTime: '18:00',
  })
  await flushPromises()
  await editMessage('A')
})

afterEach(() => {
  wrapper?.unmount()
  host?.remove()
  sessionStorage.clear()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  expect(unexpected).toEqual([])
})

async function submitAndLoseResponse() {
  const original = await pickFile('old')
  await confirmData()
  await clickSubmit()
  expect(calls).toEqual(['upload', 'submit'])
  expect(uploads).toHaveLength(1)
  expect(uploads[0]).toBe(original)
  expect(submissions[0]).toMatchObject({
    file_ids: [17], message: '<p>A</p>', request_idempotency_key: expect.any(String),
  })
  expect(successNumber()).toBeUndefined()
  expect(wrapper.find(accepted).exists()).toBe(false)
  return original
}

function expectOnlyChecks(count) {
  expect(calls).toEqual(['upload', 'submit', ...Array(count).fill('status')])
  expect(lookups).toEqual(Array(count).fill({
    scope: 'application.submit', key: submissions[0].request_idempotency_key,
  }))
}

describe('Создание заявки — сверка первой отправки после потери ответа', () => {
  it('при неизвестном результате повторяет прежнее тело и ключ без повторной загрузки файла и согласующих', async () => {
    unknownOnce = true
    const required = [{ user_id: 8, required_approval: true }]
    const recipients = vi.spyOn(wrapper.vm, 'loadRequiredResponsibles')
      .mockResolvedValueOnce(required).mockResolvedValue([])
    await submitAndLoseResponse()
    await clickSubmit()
    expect(calls).toEqual(['upload', 'submit', 'status', 'submit'])
    expect(recipients).toHaveBeenCalledTimes(1)
    expect(submissions[0].required_users).toEqual(required)
    expect(submissions[1]).toEqual(submissions[0])
    expect(lookups[0].key).toBe(submissions[0].request_idempotency_key)
    expect(successNumber()).toBe('TEST-2')
    expect(wrapper.find(start).exists()).toBe(false)
  })

  it.each([
    { title: 'без правок', revert: false },
    { title: 'после возврата текста A → B → A', revert: true },
    { title: 'после отмены выбора нового файла', removeNew: true },
  ])('$title показывает штатный успех, не отправляя повторно', async ({ revert, removeNew }) => {
    await submitAndLoseResponse()
    if (revert) {
      await editMessage('B')
      await editMessage('A')
    }
    if (removeNew) {
      await pickFile('new')
      const row = wrapper.findAll(fileRow).find(item => item.text().includes('локально'))
      expect(row).toBeDefined()
      await row.get('[aria-label="Убрать файл"]').trigger('click')
      await flushPromises()
      expect(wrapper.findAll(fileRow)).toHaveLength(1)
    }
    await clickSubmit()
    expectOnlyChecks(1)
    expect(successNumber()).toBe('TEST-1')
    expect(wrapper.find(accepted).exists()).toBe(false)
    expect(wrapper.find(start).exists()).toBe(false)
    expect(wrapper.findAll(fileRow)).toHaveLength(0)
  })

  it.each([
    { title: 'только правка текста', edit: true, fresh: false },
    { title: 'только новый одноимённый файл', edit: false, fresh: true },
    { title: 'правка текста и одноимённый файл', edit: true, fresh: true },
    { title: 'одноимённый файл и первый статус unknown', edit: false, fresh: true, unknown: true },
  ])('$title — отдельное начало, подтверждение и подача без прежних ID', async ({ edit, fresh, unknown }) => {
    const original = await submitAndLoseResponse()
    if (edit) await editMessage('B')
    const extra = fresh ? await pickFile('new') : null
    if (fresh) {
      expect(extra).not.toBe(original)
      expect(extra.size).toBe(original.size)
    }

    unknownOnce = Boolean(unknown)
    await clickSubmit()
    if (unknown) {
      expectOnlyChecks(1)
      expect(successNumber()).toBeUndefined()
      expect(wrapper.find(start).exists()).toBe(false)
      expect(wrapper.get('[data-testid="app-files-count"]').text()).toContain('Локально 1')
      await clickSubmit()
    }

    const checks = unknown ? 2 : 1
    const message = edit ? '<p>B</p>' : '<p>A</p>'
    expectOnlyChecks(checks)
    expect(successNumber()).toBeUndefined()
    const panel = wrapper.get(accepted)
    expect(panel.text()).toContain('TEST-1')
    expect(panel.get(start).text()).toBe('Начать новую заявку с правками')
    const previous = wrapper.find(submit)
    if (previous.exists()) expect(previous.element.disabled || !previous.isVisible()).toBe(true)
    expect(wrapper.getComponent(TextConstructor).props('modelValue')).toBe(message)
    expect(wrapper.findAll(fileRow)).toHaveLength(fresh ? 1 : 0)
    if (fresh) {
      expect(wrapper.get(fileRow).text()).toContain(extra.name)
      expect(wrapper.get(fileRow).text()).toContain('локально')
    }

    await panel.get(start).trigger('click')
    await flushPromises()
    expectOnlyChecks(checks)
    expect(wrapper.find(accepted).exists()).toBe(false)
    expect(wrapper.getComponent(TextConstructor).props('modelValue')).toBe(message)
    expect(wrapper.get(submit).element.disabled).toBe(true)
    await confirmData()
    expectOnlyChecks(checks)
    await clickSubmit()

    expect(calls.slice(2 + checks)).toEqual(fresh ? ['upload', 'submit'] : ['submit'])
    expect(uploads).toHaveLength(fresh ? 2 : 1)
    if (fresh) expect(uploads[1]).toBe(extra)
    expect(submissions).toHaveLength(2)
    expect(submissions[1]).toMatchObject({
      message, file_ids: fresh ? [18] : [], request_idempotency_key: expect.any(String), data_approval: true,
    })
    expect(submissions[1].attachments[0].data.items).toMatchObject([{ name: 'Кабель', count: 1 }])
    expect(submissions[1].request_idempotency_key).not.toBe(submissions[0].request_idempotency_key)
    expect(successNumber()).toBe('TEST-2')
  })
})

it('после применения правки ТМЦ обычная подача показывает успех без предложения новой заявки', async () => {
  // У семи сценариев сверки форма и список ТМЦ заменены заглушками.
  // Здесь создаём пустую форму с настоящими строками и обычным ответом на первый POST.
  wrapper.unmount()
  const itemStubs = { ...stubs, ItemsForm: false, ItemsList: false }
  vi.stubGlobal('fetch', async (url, opts = {}) => {
    const path = url.split('?')[0]
    if (path === '/api/unload-places' && (opts.method || 'GET') === 'GET') {
      return ok([{ id: 5, name: 'Учебное место', status: 'active' }])
    }
    if (path === '/api/applications/submit-complete-application' && opts.method === 'POST') {
      calls.push('submit')
      submissions.push(JSON.parse(opts.body))
      return ok({ application_id: 3, application_number: 'TEST-3' })
    }
    return respond(url, opts)
  })
  wrapper = mount(CreateApplication, { attachTo: host, global: { stubs: itemStubs } })
  await flushPromises()
  await wrapper.vm.handleAttachmentAdded({
    id: 1, template_id: 1, local_id: 'goods', attachment_type: 'items', name: 'goods', display_name: 'Ввоз ТМЦ',
  })
  Object.assign(wrapper.vm.attachmentDatesByAttachment.goods, {
    isOneDay: true, singleDate: '02.07.2030', startTime: '09:00', endTime: '18:00',
  })
  await flushPromises()

  const name = () => wrapper.get('.items-form-container .name-cell input')
  const apply = () => wrapper.get('.data__completion .add-button')
  const row = () => wrapper.get('.data__list .table-row')
  await name().setValue('Кабель')
  expect(apply().text()).toBe('Добавить')
  expect(apply().element.closest('[inert]')).toBeNull()
  await apply().trigger('click')
  expect(row().get('.name-col').text()).toBe('Кабель')
  await wrapper.get('.completion__unloading .unloading__item').trigger('click')

  await row().get('button[title="Редактировать"]').trigger('click')
  expect(name().element.value).toBe('Кабель')
  expect(apply().text()).toBe('Применить')
  await name().setValue('Переходник')
  await wrapper.get('.items-form-container input[type="number"]').setValue('2')
  await apply().trigger('click')
  expect(apply().text()).toBe('Добавить')
  expect(wrapper.findAll('.data__list .table-row')).toHaveLength(1)
  expect(row().get('.name-col').text()).toBe('Переходник')
  expect(row().get('.quantity-col').text()).toBe('2')

  await confirmData()
  await clickSubmit()
  expect(calls).toEqual(['submit'])
  expect(submissions[0].attachments[0].data.items).toMatchObject([{ name: 'Переходник', count: 2 }])
  expect(successNumber()).toBe('TEST-3')
  expect(wrapper.find(accepted).exists()).toBe(false)
  expect(wrapper.find(start).exists()).toBe(false)
})
