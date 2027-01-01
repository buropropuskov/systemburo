import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { uploadImportList } from '@/api/blankImport'
import { apiRequest } from '@/api/client'
import CreateApplication from '../CreateApplication.vue'

vi.mock('@/api/client', () => ({ apiRequest: vi.fn(async () => ({ ok: true, json: async () => [] })) }))
vi.mock('@/api/blankImport', () => ({ uploadImportList: vi.fn() }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 'test' }) }))
vi.mock('@/stores/permissions', () => ({
  usePermissionsStore: () => ({ hasPermission: key => key === 'action.import.list' }),
}))
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }))
vi.mock('@/services/applicationCommand', () => ({ recoverApplicationCommand: async () => null }))

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
  vi.setSystemTime(new Date('2026-09-05T06:00:00Z'))
})
afterEach(() => vi.useRealTimers())

const first = { id: 1, plateNumber: 'По факту', mark: 'Исходная' }
const regular = 'А 000 АА 000'

async function setup() {
  const wrapper = shallowMount(CreateApplication, {
    global: {
      stubs: { BlankImportPanel: false, BlankImportResult: false, ImportByFactChoice: false, ApplicationDataNotice: false },
    },
  })
  await flushPromises()
  const { vm } = wrapper
  // Два экземпляра одного шаблона в заявке.
  vm.attachments = ['a', 'b'].map(local_id => ({ id: 8, local_id, attachment_type: 'cars', blank_import_ready: true }))
  vm.vehiclesByAttachment = { a: [{ ...first }], b: [] }
  vm.vehicleIdCounter = 2
  const day = { isOneDay: true, singleDate: '05.09.2026', startTime: '10:00', endTime: '18:00' }
  vm.attachmentDatesByAttachment = { a: { ...day }, b: { ...day } }
  vm.fieldConfigByAttachment = { 8: { unloading_places: { visible: false }, passage_tables: { visible: false } } }
  vm.selectedAttachment = vm.attachments[1]
  await flushPromises()
  return wrapper
}

async function importRows(wrapper, numbers, expected, marks = []) {
  const rows = numbers.map((number, i) => ({
    row_number: i + 2, vehicle: { car_number: number, car_brand: marks[i] || 'Из бланка' }, errors: [], warnings: [],
  }))
  uploadImportList.mockResolvedValueOnce({ summary: { read: rows.length, accepted: rows.length, rejected: 0 }, rows })
  wrapper.vm.toggleImportMode()
  await wrapper.vm.uploadImportFile(new File(['x'], 'cars.xlsx'))
  await flushPromises()
  expect(wrapper.get('[data-testid="bim-pending-count"]').text()).toBe(String(expected))
  await wrapper.get('[data-testid="bim-pd-consent-checkbox"]').setValue(true)
  const submit = wrapper.get('[data-testid="bim-submit"]')
  expect(submit.element.disabled).toBe(expected === 0)
  return submit
}

describe('Импорт машин «По факту» в разных вложениях заявки', () => {
  it('при занятом лимите добавляет из смешанного бланка только машину с номером', async () => {
    const wrapper = await setup()
    const { vm } = wrapper
    const submit = await importRows(wrapper, ['По факту', regular], 1)
    expect(vm.vehicles).toMatchObject([{ plateNumber: regular, isPending: true }])
    await submit.trigger('click')
    expect(vm.vehiclesByAttachment.a).toEqual([first])
    expect(vm.vehiclesByAttachment.b.map(row => row.plateNumber)).toEqual([regular])
    expect(vm.pendingImportCount).toBe(0)
  })

  it('при повторе разрешает добавить машину после удаления первой из другого вложения', async () => {
    const wrapper = await setup()
    const { vm } = wrapper
    await importRows(wrapper, ['По факту'], 0)
    expect(vm.vehiclesByAttachment.b).toEqual([])
    expect(vm.vehiclesByAttachment.a).toEqual([first])
    await vm.handleAttachmentSelected(vm.attachments[0])
    vm.deleteVehicle(first.id)
    await vm.handleAttachmentSelected(vm.attachments[1])
    const submit = await importRows(wrapper, ['По факту'], 1)
    await submit.trigger('click')
    expect(vm.vehiclesByAttachment.a).toEqual([])
    expect(vm.vehiclesByAttachment.b).toMatchObject([{ plateNumber: 'По факту', mark: 'Из бланка' }])
    expect(vm.pendingImportCount).toBe(0)
  })
})

async function mixedImport() {
  const wrapper = await setup()
  wrapper.vm.vehiclesByAttachment.a = []
  await importRows(wrapper, ['По факту', 'По факту', regular], 1, ['Фургон', 'Пикап', 'Седан'])
  expect(wrapper.vm.vehicles).toMatchObject([{ plateNumber: regular, mark: 'Седан', isPending: true }])
  return wrapper
}

function dropdown(wrapper) {
  return wrapper.get('.fact-choice').findComponent({ name: 'BaseDropdown' })
}

async function choose(wrapper, number) {
  const picker = dropdown(wrapper)
  expect(picker.props('options').map(option => option.id)).toContain(number)
  picker.vm.$emit('update:modelValue', number)
  await flushPromises()
}

describe('Выбор одной машины «По факту» в сводке импорта', () => {
  it('меняет строку 2 на 3 и снимает выбор, сохраняя машину с номером и отметку', async () => {
    const wrapper = await mixedImport()
    const { vm } = wrapper
    const sedanId = vm.vehicles[0].id
    for (const [number, mark] of [[2, 'Фургон'], [3, 'Пикап'], [0, null]]) {
      await choose(wrapper, number)
      expect(dropdown(wrapper).props('modelValue')).toBe(number)
      const byFact = vm.vehicles.filter(row => row.plateNumber === 'По факту')
      expect(byFact).toMatchObject(mark ? [{ mark, isPending: true }] : [])
      expect(vm.vehicles).toContainEqual(expect.objectContaining({ id: sedanId, plateNumber: regular, isPending: true }))
      expect(wrapper.get('[data-testid="bim-pending-count"]').text()).toBe(mark ? '2' : '1')
      expect(wrapper.get('[data-testid="bim-pd-consent-checkbox"]').element.checked).toBe(true)
    }
    await wrapper.get('[data-testid="bim-submit"]').trigger('click')
    expect(vm.vehicles).toMatchObject([{ id: sedanId, plateNumber: regular, pdConsent: true }])
    expect(vm.pendingImportCount).toBe(0)
  })

  it('после закрытия удаляет предварительные строки и не переносит выбор в новый разбор', async () => {
    const wrapper = await mixedImport()
    await choose(wrapper, 3)
    expect(wrapper.vm.pendingImportCount).toBe(2)
    await wrapper.get('[data-testid="blank-import-close"]').trigger('click')
    expect(wrapper.vm.vehicles).toEqual([])
    await importRows(wrapper, ['По факту', 'По факту', regular], 1)
    expect(dropdown(wrapper).props('modelValue')).toBeNull()
    expect(wrapper.vm.vehicles).toMatchObject([{ plateNumber: regular, isPending: true }])
  })

  it('при загрузке другого файла оставляет выбранную машину в очереди и не заменяет её строкой с тем же номером', async () => {
    const wrapper = await mixedImport()
    const { vm } = wrapper
    await choose(wrapper, 2)
    const selected = vm.vehicles.find(row => row.plateNumber === 'По факту')
    await wrapper.get('[data-testid="bim-reset"]').trigger('click')
    const rows = ['Другая', 'Ещё одна'].map((car_brand, i) => ({
      row_number: i + 2, vehicle: { car_number: 'По факту', car_brand }, errors: [], warnings: [],
    }))
    uploadImportList.mockResolvedValueOnce({ summary: { read: 2, accepted: 2, rejected: 0 }, rows })
    await vm.uploadImportFile(new File(['y'], 'other.xlsx'))
    await flushPromises()
    expect(dropdown(wrapper).exists()).toBe(false)
    expect(vm.vehicles).toHaveLength(2)
    expect(vm.vehicles).toContainEqual(expect.objectContaining({ id: selected.id, mark: 'Фургон', isPending: true }))
    expect(wrapper.get('[data-testid="bim-pd-consent-checkbox"]').element.checked).toBe(false)
  })

  it('после удаления прежней машины позволяет выбрать единственную строку без повторной загрузки', async () => {
    const wrapper = await setup()
    const { vm } = wrapper
    vm.vehiclesByAttachment.a = []
    await importRows(wrapper, ['По факту'], 1, ['Первая'])
    const previousId = vm.vehicles[0].id
    await wrapper.get('[data-testid="bim-reset"]').trigger('click')
    uploadImportList.mockResolvedValueOnce({
      rows: [{ row_number: 7, vehicle: { car_number: 'По факту', car_brand: 'Вторая' } }],
    })
    await vm.uploadImportFile(new File(['x'], 'second.xlsx'))
    await flushPromises()
    expect(dropdown(wrapper).exists()).toBe(false)
    vm.deleteVehicle(previousId)
    await flushPromises()
    expect(vm.vehicles).toEqual([])
    await choose(wrapper, 7)
    expect(vm.vehicles).toMatchObject([{ mark: 'Вторая', isPending: true }])
  })

  it('при медленном ответе справочника в списке уже есть машины с номерами', async () => {
    const wrapper = await setup()
    wrapper.vm.vehiclesByAttachment.a = []
    let release
    const formats = new Promise(resolve => { release = resolve })
    apiRequest.mockImplementationOnce(() => formats)
    try {
      const submit = await importRows(wrapper, ['По факту', 'По факту', regular], 1)
      expect(apiRequest).toHaveBeenCalledWith('/license-plate-formats', expect.anything())
      await choose(wrapper, 2)
      await submit.trigger('click')
      expect(wrapper.vm.vehicles.map(v => v.plateNumber)).toEqual([regular, 'По факту'])
    } finally {
      release({ ok: true, json: async () => [] })
      await flushPromises()
    }
    expect(wrapper.vm.vehicles).toHaveLength(2)
  })

  it('после ручной правки выбранной машины с прежним id сохраняет её и закрывает выбор другой строки', async () => {
    const wrapper = await mixedImport()
    const { vm } = wrapper
    await choose(wrapper, 3)
    const selected = vm.vehicles.find(row => row.plateNumber === 'По факту')
    vm.handleVehicleUpdated({ id: selected.id, plateNumber: 'По факту', mark: 'Исправлено вручную' })
    await flushPromises()
    expect(wrapper.get('.fact-choice').text()).toContain('из строки 3 изменена вручную')
    expect(dropdown(wrapper).exists()).toBe(false)
    expect(vm.pendingImportCount).toBe(2)
    await wrapper.get('[data-testid="bim-submit"]').trigger('click')
    expect(vm.vehicles).toHaveLength(2)
    expect(vm.vehicles.filter(row => row.plateNumber === 'По факту')).toMatchObject([
      { id: selected.id, mark: 'Исправлено вручную', pdConsent: true },
    ])
    expect(vm.pendingImportCount).toBe(0)
  })
})
