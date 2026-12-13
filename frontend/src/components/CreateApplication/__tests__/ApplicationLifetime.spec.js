import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, nextTick } from 'vue'
import { recoverApplicationCommand } from '@/services/applicationCommand'
import { apiRequest } from '@/api/client'
import { confirmIfAnyDirty, hasAnyDirty, installBeforeUnloadGuard, resolveDirtyConfirm } from '@/utils/dirtyTracker'
import DirtyConfirmModal from '@/components/DirtyConfirmModal.vue'
import CreateApplication from '../CreateApplication.vue'

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn(),
  createExtendedTimeoutSignal: () => undefined,
}))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ token: 'test', userId: 7, userPayload: { user_id: 7, sid: 'a' }, isAuthenticated: true }),
}))
vi.mock('@/services/applicationCommand', () => ({
  prepareApplicationCommand: async () => ({ key: 'trial' }),
  finishApplicationCommand: vi.fn(),
  recoverApplicationCommand: vi.fn(async () => null),
  resetApplicationCommand: async () => {},
}))

const upload = vi.fn()
const files = defineComponent({
  template: '<span />',
  methods: { hasPendingFiles: () => true, uploadPending: upload, reset: vi.fn() },
})
async function form() {
  const wrapper = shallowMount(CreateApplication, {
    global: { stubs: { ApplicationFilesUpload: files, TextConstructor: { template: '<div><slot name="attachments" /></div>' } } },
  })
  await flushPromises()
  return wrapper
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  apiRequest.mockImplementation(async url => ({
    ok: true, json: async () => url === '/user-data' ? { organization: 'Отдел' }
      : url.endsWith('/submit-complete-application') ? { application_number: '001', application_id: 1 } : [],
  }))
})
afterEach(() => { resolveDirtyConfirm(false) })

describe('Неподанная заявка', () => {
  it('предупреждает об уходе, не предлагает сохранить, отмена сохраняет ввод в форме', async () => {
    installBeforeUnloadGuard()
    const w = await form()
    mount(DirtyConfirmModal)
    expect(hasAnyDirty()).toBe(false)
    w.vm.message = 'Учебная заявка'
    const closing = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(closing)
    expect(closing.defaultPrevented).toBe(true)
    const leaving = confirmIfAnyDirty()
    await nextTick()
    const modal = document.querySelector('.dirty-modal')
    expect(modal.textContent).toContain('Неподанная заявка')
    expect(modal.textContent).not.toContain('Учебная заявка')
    expect(modal.querySelector('.dirty-modal__btn--save')).toBeNull()
    modal.querySelector('.dirty-modal__btn--cancel').click()
    expect(await leaving).toBe(false)
    expect(w.vm.message).toBe('Учебная заявка')
    w.unmount()
    expect(hasAnyDirty()).toBe(false)
  })

  it('после закрытия формы прекращает очередь проверок машин', async () => {
    const { vm } = await form()
    vm.attachments = [{ local_id: 'a', attachment_type: 'cars' }]
    vm.vehiclesByAttachment = { a: [{ plateNumber: 'A' }, { plateNumber: 'B' }] }
    let resolve
    apiRequest.mockClear().mockImplementationOnce(() => new Promise(done => { resolve = done }))
    const check = vm.checkVehiclesBeforeSubmit()
    vm.closeApplicationForm()
    resolve({ ok: true, json: async () => ({ active: true }) })
    expect(await check).toEqual([])
    expect(apiRequest).toHaveBeenCalledTimes(1)
  })

  it('сохраняет новый ввод и файлы при позднем подтверждении прежней заявки', async () => {
    const { vm } = await form()
    vm.message = 'Первая'
    vm.trackSubmittedForm()
    vm.message = 'Следующая'
    vm.pendingFileCount = 1
    recoverApplicationCommand.mockResolvedValueOnce({ application_id: 7, application_number: 'Test' })
    expect(await vm.recoverSubmittedCommand()).toBe(true)
    expect(vm.showSuccessModal).toBe(false)
    expect(vm.message).toBe('Следующая')
    expect(vm.pendingFileCount).toBe(1)
    expect(hasAnyDirty()).toBe(true)
  })

  it('очищает незавершённую форму при уходе в кэш страниц', async () => {
    const w = await form()
    w.vm.message = 'Ввод'
    w.vm.deferBuffer.files.push(new File(['x'], 'one.txt'))
    w.vm.employeesByAttachment = { a: [{ passportSeriesNumber: '0000000000' }] }
    window.dispatchEvent(new Event('pagehide'))
    expect(w.vm.message).toBe('')
    expect(w.vm.deferBuffer.files).toHaveLength(0)
    expect(w.vm.employeesByAttachment).toEqual({})
    expect(hasAnyDirty()).toBe(false)
  })

  it('не загружает файлы до подтверждения, при сбое не подаёт, при успехе передаёт ID', async () => {
    const w = await form()
    const vm = w.vm
    vm.attachments = [{ local_id: 'p', id: 2, attachment_type: 'people' }]
    vm.selectedAttachment = vm.attachments[0]
    vm.pendingFileCount = 1
    vm.attachmentDatesByAttachment = { p: vm.getDefaultDateData() }
    await nextTick()
    await vm.submitApplication()
    expect(upload).not.toHaveBeenCalled()
    upload.mockRejectedValueOnce(new Error('Ошибка загрузки'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try { await vm.sendCompleteApplication() } finally { log.mockRestore() }
    expect(upload).toHaveBeenCalledTimes(1)
    const requests = () => apiRequest.mock.calls.filter(([url]) => url.endsWith('/submit-complete-application'))
    expect(requests()).toHaveLength(0)
    expect(hasAnyDirty()).toBe(true)
    upload.mockResolvedValueOnce([17, 26])
    await vm.sendCompleteApplication()
    expect(requests()).toHaveLength(1)
    expect(JSON.parse(requests()[0][1].body).file_ids).toEqual([17, 26])
    expect(vm.showSuccessModal).toBe(true)
    expect(hasAnyDirty()).toBe(false)
  })
})
