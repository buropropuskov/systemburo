import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { uploadImportList } from '@/api/blankImport'
import CreateApplication from '../CreateApplication.vue'

const notify = vi.fn()
vi.mock('@/api/client', () => ({ apiRequest: async () => ({ ok: true, json: async () => [] }) }))
vi.mock('@/api/blacklist', () => ({
  checkPersonBlacklist: async () => null, checkVehicleBlacklist: async () => null,
}))
vi.mock('@/api/marks', () => ({ listMarks: async () => [] }))
vi.mock('@/api/blankImport', () => ({ uploadImportList: vi.fn() }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 'test', userPayload: { user_id: 7 } }) }))
vi.mock('@/stores/permissions', () => ({
  usePermissionsStore: () => ({ effective: {}, denied: [], hasPermission: key => key === 'action.import.list' }),
}))
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }))
vi.mock('@/services/applicationCommand', () => ({ recoverApplicationCommand: async () => null }))

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

const kinds = [
  { type: 'people', list: 'employees', editor: 'employeeForm', entity: 'Employee', field: 'lastName' },
  { type: 'cars', list: 'vehicles', editor: 'vehicleForm', entity: 'Vehicle', field: 'mark' },
]

async function setup({ type, list, editor, entity, field }, edit = true) {
  const { vm } = shallowMount(CreateApplication, {
    global: { stubs: { EmployeeForm: false, VehicleForm: false, BlankImportPanel: false } },
  })
  await flushPromises()
  await vm.applyDraftData({
    attachments: [{ id: 8, local_id: 'a', attachment_type: type, blank_import_ready: true }],
    [list + 'ByAttachment']: { a: [{ id: 1, ...row(type, field, 'Исходная') }] },
  })
  await flushPromises()
  if (edit) vm['edit' + entity](vm[list][0])
  await flushPromises()
  const form = vm.$refs[editor]
  if (type === 'people') form.lastName = 'Правка'
  else form.numberParts = ['3333']
  vm.toggleImportMode()
  await flushPromises()
  return vm
}

function row(type, field, name) {
  return type === 'people'
    ? { [field]: name, firstName: 'Тест', middleName: '', position: '' }
    : { [field]: name, plateNumber: name === 'Исходная' ? '1111' : '2222' }
}

function expectEntry(vm, { editor, type, entity, list }, edit = true) {
  const form = vm.$refs[editor]
  expect(form.$el.style.display).not.toBe('none')
  if (type === 'people') expect(form.lastName).toBe('Правка')
  else expect(form.numberParts).toEqual(['3333'])
  expect(form['editing' + entity]).toBe(edit ? vm[list][0] : null)
}

describe.each(kinds)('Ручной ввод при импорте $type', kind => {
  const { type, entity, field, list, editor } = kind

  it('возвращает правку после закрытия без файла, не помечает её предварительной', async () => {
    const vm = await setup(kind)
    expect(vm.$refs[editor].$el.style.display).toBe('none')
    vm.closeImportMode()
    await flushPromises()
    expectEntry(vm, kind)
    vm.$refs[editor].$emit(entity.toLowerCase() + '-updated', { id: 1, [field]: 'Правка' })
    vm.$refs[editor].cancelEdit()
    vm.toggleImportMode()
    vm.stageImportRows({ attachmentType: type, rows: [row(type, field, 'Из файла')] })
    expect(vm.pendingImportCount).toBe(1)
    vm.closeImportMode()
    expect(vm[list]).toEqual([{ id: 1, [field]: 'Правка' }])
  })

  it('сохраняет добавляемую строку после ошибки и закрытия через шапку списка', async () => {
    const vm = await setup(kind, false)
    uploadImportList.mockRejectedValueOnce(new Error('Сбой'))
    await vm.uploadImportFile(new File(['x'], 'blank.xlsx'))
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ bold: 'Сбой' }))
    vm.toggleImportMode()
    await flushPromises()
    expectEntry(vm, kind, false)
  })

  it('смена вложения при открытом импорте не переносит ввод на строку с тем же номером', async () => {
    const vm = await setup(kind)
    const next = { ...vm.attachments[0], local_id: 'b' }
    vm.attachments.push(next)
    vm[list + 'ByAttachment'].b = [{ id: 1, ...row(type, field, 'Вторая') }]
    vm.selectAttachment(next)
    await flushPromises()
    expect(vm.importMode).toBe(false)
    expect(vm.$refs[editor]['editing' + entity]).toBeNull()
    expect(vm[list][0][field]).toBe('Вторая')
    expect(vm[list + 'ByAttachment'].a[0][field]).toBe('Исходная')
  })

  it('игнорирует ответ после закрытия импорта во время запроса', async () => {
    const vm = await setup(kind)
    let finish
    uploadImportList.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const request = vm.uploadImportFile(new File(['x'], 'blank.xlsx'))
    vm.closeImportMode()
    finish({ rows: [row(type, field, 'Поздняя строка')] })
    await request
    await flushPromises()
    expectEntry(vm, kind)
    expect(vm[list]).toHaveLength(1)
    expect(vm.importResult).toBeNull()
  })

  it('показывает незавершённый ввод вместо отправки без него', async () => {
    const vm = await setup(kind, false)
    const send = vi.spyOn(vm, 'checkVehiclesBeforeSubmit')
    await vm.submitApplication()
    await flushPromises()
    expectEntry(vm, kind, false)
    expect(send).not.toHaveBeenCalled()
    expect(vm.importPausedForEdit).toBe(true)
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ bold: 'Добавьте запись или очистите поля.' }))
  })

  it.each(['delete', 'clear'])('убирает правку удалённой строки при %s', async action => {
    const vm = await setup(kind)
    if (action === 'delete') vm['delete' + entity](1)
    else vm.clearList(type)
    vm.closeImportMode()
    await flushPromises()
    expect(vm.$refs[editor]['editing' + entity]).toBeNull()
    expect(vm[list]).toEqual([])
  })

  it('оставляет ручную правку и подтверждённую строку файла раздельно', async () => {
    const vm = await setup(kind)
    vm.stageImportRows({ attachmentType: type, rows: [row(type, field, 'Из файла')] })
    vm.handleImportRows({ attachmentType: type, rows: [] })
    await flushPromises()
    expectEntry(vm, kind)
    expect(vm[list].map(row => row[field])).toEqual(['Исходная', 'Из файла'])
    expect(vm.pendingImportCount).toBe(0)
  })

  it('не заменяет начатый ввод другой строкой, оставляет доступ к разбору', async () => {
    const vm = await setup(kind)
    vm.importResult = { rows: [], summary: { read: 1, accepted: 1, rejected: 0 } }
    vm.stageImportRows({ attachmentType: type, rows: [row(type, field, 'Из файла')] })
    vm['edit' + entity](vm[list][1])
    await flushPromises()
    expectEntry(vm, kind)
    expect(vm.importPausedForEdit).toBe(true)
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ bold: expect.stringContaining('отмените правку') }))
    vm.$refs[editor].cancelEdit()
    await flushPromises()
    expect(vm.importPausedForEdit).toBe(false)
    expect(vm.importResult.summary.read).toBe(1)
    expect(vm.pendingImportCount).toBe(1)
    vm['edit' + entity](vm[list][1])
    await flushPromises()
    expect(vm.$refs[editor]['editing' + entity]).toBe(vm[list][1])
  })
})
