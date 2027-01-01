import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, nextTick } from 'vue'
import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils'
import { BY_FACT_ALREADY_ADDED, BY_FACT_PERIOD_RULE } from '@/utils/byFactVehicle'
import VehicleForm from '../VehicleForm.vue'

vi.mock('@/api/client', () => ({ apiRequest: async () => ({ ok: true, json: async () => [] }) }))
vi.mock('@/api/blacklist', () => ({ checkVehicleBlacklist: async () => null }))
vi.mock('@/api/marks', () => ({ listMarks: async () => [] }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 'test' }) }))
const notify = vi.fn()
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }))

enableAutoUnmount(afterEach)
beforeEach(() => {
  notify.mockClear()
  vi.setSystemTime(new Date('2026-09-05T06:00:00Z'))
})
afterEach(() => vi.useRealTimers())

const fact = () => ({ id: 1, plateNumber: 'По факту', mark: 'Модель', unloadPlaces: [1], passage_tables: [2] })

async function openForm(props) {
  const wrapper = shallowMount(VehicleForm, {
    props: { entryPeriod: { date_from: '2026-09-05', date_to: '2026-09-05' }, ...props },
  })
  await flushPromises()
  await wrapper.setData({ selectedMark: 'Модель', selectedUnloadingPlaces: [1], selectedPassageTables: [2] })
  return wrapper
}

describe('Машина «По факту» в разных вложениях одной заявки', () => {
  it('учитывает другое вложение и разрешает добавление сразу после удаления первой машины', async () => {
    const scope = reactive({ a: [fact()], b: [] })
    const wrapper = await openForm({ existingVehicles: scope.b, byFactScope: scope })
    await wrapper.get('.number-fact input').setValue(true)
    const add = wrapper.get('button.add-button')
    expect(add.element.disabled).toBe(true)
    expect(wrapper.vm.getTooltipMessage).toContain(BY_FACT_ALREADY_ADDED)
    wrapper.vm.addVehicle()
    expect(wrapper.emitted('vehicle-added')).toBeUndefined()

    scope.a.splice(0, 1)
    await nextTick()
    expect(add.element.disabled).toBe(false)
    await add.trigger('click')
    expect(wrapper.emitted('vehicle-added')[0][0].plateNumber).toBe('По факту')
  })

  it('при правке исключает только саму строку, даже если в другом вложении совпадает id', async () => {
    const scope = reactive({ a: [fact()], b: [fact()] })
    const wrapper = await openForm({ existingVehicles: scope.b, byFactScope: scope })
    await wrapper.vm.editVehicle(scope.b[0])
    expect(wrapper.vm.getTooltipMessage).toContain(BY_FACT_ALREADY_ADDED)
    wrapper.vm.addVehicle()
    expect(wrapper.emitted('vehicle-updated')).toBeUndefined()

    delete scope.a
    await nextTick()
    expect(wrapper.get('button.add-button').element.disabled).toBe(false)
    await wrapper.get('button.add-button').trigger('click')
    expect(wrapper.emitted('vehicle-updated')[0][0]).toMatchObject({ id: 1, plateNumber: 'По факту' })
  })

  it('без карты вложений сохраняет проверку текущего списка и срока', async () => {
    const wrapper = await openForm({ existingVehicles: [fact()] })
    await wrapper.get('.number-fact input').setValue(true)
    expect(wrapper.vm.getTooltipMessage).toContain(BY_FACT_ALREADY_ADDED)
    await wrapper.setProps({ existingVehicles: [], entryPeriod: { date_from: '2026-09-05', date_to: '2026-09-10' } })
    expect(wrapper.vm.getTooltipMessage).toContain(BY_FACT_PERIOD_RULE)
    expect(wrapper.get('button.add-button').element.disabled).toBe(true)
  })

  it.each([
    ['занят', [fact()], [12]],
    ['свободен', [], [11, 12]],
  ])('выбор из каталога, лимит %s — сохраняет обычный номер и пропускает лишние «По факту»', async (_, existing, ids) => {
    const wrapper = await openForm({ byFactScope: { a: existing, b: [] } })
    wrapper.vm.onExistingCarsSelected([
      { id: 11, number: 'По факту', mark: 'Первая' },
      { id: 12, number: 'А 000 АА 000', mark: 'По факту' },
      { id: 13, number: 'ПО  ФАКТУ', mark: 'Вторая' },
    ])
    await nextTick()
    await wrapper.get('button.add-existing-btn').trigger('click')
    expect(wrapper.emitted('vehicles-added')[0][0].map(row => row.existingCarId)).toEqual(ids)
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ bold: BY_FACT_ALREADY_ADDED }))
  })
})
