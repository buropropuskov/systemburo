import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { apiRequest } from '@/api/client'
import { useMaintenanceStore } from '@/stores/maintenance'
import { confirmIfAnyDirty, confirmState, resolveDirtyConfirm, saveAllDirty } from '@/utils/dirtyTracker'
import Organizations from '../OrganizationsManagement.vue'
import Places from '../SelectUnloadPlaces.vue'
import Tables from '../SelectTables.vue'
import Users from '../ResponsibleUsersSection.vue'

const { push, notify } = vi.hoisted(() => ({ push: vi.fn(), notify: vi.fn() }))
vi.mock('@/router', () => ({
  default: { push, currentRoute: { value: { path: '/admin/organizations' } } },
}))
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }))

const scenarios = [
  { path: 'unload-places', component: Places, ref: 'places', save: 'saveUnloadPlaces',
    edited: 'selectedUnloadPlaces', original: 'originalSelectedPlaces', rows: [{ id: 8 }] },
  { path: 'tables', component: Tables, ref: 'tables', save: 'saveOrganizationTables',
    edited: 'selectedTables', original: 'originalSelectedTables', rows: [{ table: { id: 8 } }] },
  { path: 'users', component: Users, ref: 'responsibles', save: 'saveResponsibleUsers',
    edited: 'selectedUsers', original: 'originalSelectedUsers',
    rows: [{ id: 8, is_primary: false, required_approval: true }] },
]

function reply(status, data) {
  const ok = status === 200
  return new Response(JSON.stringify(ok ? { success: true, data } : { success: false, message: 'SQLSTATE' }), {
    status, headers: { 'Content-Type': 'application/json' },
  })
}

function card({ component, edited, original }) {
  const vm = {
    entity: { id: 4 }, entityType: 'organization', [edited]: [{ id: 6 }], [original]: [{ id: 5 }],
    allUsers: [{ id: 8 }], $emit: vi.fn(),
  }
  for (const [key, fn] of Object.entries(component.methods)) vm[key] = fn.bind(vm)
  return vm
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resolveDirtyConfirm(false)
})

describe.each(scenarios)('Привязки организации · $path', scenario => {
  const { path, edited, original, save, rows, ref } = scenario

  it('при отказе сверяет фактический выбор без перехода и повторной записи', async () => {
    const vm = card(scenario)
    fetch.mockResolvedValueOnce(reply(500)).mockResolvedValueOnce(reply(200, rows))
    expect(await vm[save]()).toBe(false)
    expect(fetch.mock.calls.map(([url, options]) => [url, options.method || 'GET'])).toEqual([
      ['/api/organizations/4/' + path, 'PUT'], ['/api/organizations/4/' + path, 'GET'],
    ])
    expect(push).not.toHaveBeenCalled()
    expect(vm.$emit).not.toHaveBeenCalled()
    expect(vm[edited][0].id).toBe(8)
    expect(vm[original]).toEqual(vm[edited])
    if (path === 'users') expect(vm[edited][0]).toMatchObject({ is_primary: false, required_approval: true })
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'error' }))
    expect(JSON.stringify(notify.mock.calls)).not.toContain('SQLSTATE')
  })

  it('не заменяет данные пустым списком, если сверка тоже не удалась', async () => {
    const vm = card(scenario)
    fetch.mockResolvedValueOnce(reply(500)).mockResolvedValueOnce(reply(500))
    expect(await vm[save]()).toBe(false)
    expect(vm[edited]).toEqual([{ id: 6 }])
    expect(vm[original]).toEqual([{ id: 5 }])
    expect(push).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(notify.mock.calls[0][0].bold).toContain('Обновите карточку')
  })

  it('не затирает новый выбор во время сверки', async () => {
    const vm = card(scenario)
    fetch.mockResolvedValueOnce(reply(500)).mockImplementationOnce(async () => {
      vm[edited] = [{ id: 9 }]
      return reply(200, rows)
    })
    await vm[save]()
    expect(vm[edited]).toEqual([{ id: 9 }])
    expect(vm[original][0].id).toBe(8)
  })

  it('не применяет сверку к другой карточке', async () => {
    const vm = card(scenario)
    fetch.mockResolvedValueOnce(reply(500)).mockImplementationOnce(async () => {
      vm.entity = { id: 7 }
      return reply(200, rows)
    })
    await vm[save]()
    expect(vm[edited]).toEqual([{ id: 6 }])
    expect(vm[original]).toEqual([{ id: 5 }])
    expect(notify).not.toHaveBeenCalled()
  })

  it('не дублирует запись при повторном сохранении до ответа', async () => {
    const vm = card(scenario)
    fetch.mockResolvedValueOnce(reply(500)).mockResolvedValueOnce(reply(200, []))
    const first = vm[save]()
    expect(await vm[save]()).toBe(false)
    expect(await first).toBe(false)
    expect(fetch.mock.calls.map(([, options]) => options.method || 'GET')).toEqual(['PUT', 'GET'])
  })

  it('отменяет уход через «Сохранить все», даже если сверка уже сняла признак изменений', async () => {
    const vm = card(scenario)
    const host = {
      refreshData: vi.fn(), fetchCurrentUser: vi.fn(), $refs: { [ref]: vm },
      get isDirty() { return this[ref + 'Dirty'] },
      get [ref + 'Dirty']() { return vm[edited].length !== 0 },
    }
    Organizations.mounted.call(host)
    try {
      fetch.mockResolvedValueOnce(reply(500)).mockResolvedValueOnce(reply(200, []))
      const leaving = confirmIfAnyDirty()
      expect(confirmState.show).toBe(true)
      expect(await saveAllDirty()).toBe(false)
      expect(confirmState.show).toBe(false)
      expect(await leaving).toBe(false)
      expect(host.isDirty).toBe(false)
    } finally {
      host._stopGuard()
    }
  })
})

it('сохраняет переход при обычном чтении и при сохранении компании', async () => {
  fetch.mockResolvedValueOnce(reply(500)).mockResolvedValueOnce(reply(500)).mockResolvedValueOnce(reply(200, []))
  await apiRequest('/organizations/4/tables')
  const vm = card(scenarios[1])
  vm.entityType = 'company'
  await vm.saveOrganizationTables()
  expect(push.mock.calls).toEqual([['/500'], ['/500']])
})

it('при 503 по-прежнему проверяет техработы', async () => {
  const probe = vi.spyOn(useMaintenanceStore(), 'fetchStatus').mockResolvedValue(false)
  fetch.mockResolvedValueOnce(reply(503)).mockResolvedValueOnce(reply(200, []))
  await card(scenarios[0]).saveUnloadPlaces()
  expect(probe).toHaveBeenCalledOnce()
  expect(push).not.toHaveBeenCalled()
})

it('не закрывает новое предупреждение при отказе прежнего сохранения', async () => {
  const vm = card(scenarios[0])
  const host = {
    refreshData: vi.fn(), fetchCurrentUser: vi.fn(), $refs: { places: vm },
    isDirty: true, placesDirty: true,
  }
  Organizations.mounted.call(host)
  try {
    fetch.mockResolvedValueOnce(reply(500)).mockResolvedValueOnce(reply(200, []))
    const leaving = confirmIfAnyDirty()
    const saving = saveAllDirty()
    resolveDirtyConfirm(false)
    const second = confirmIfAnyDirty()
    expect(await leaving).toBe(false)
    expect(await saving).toBe(false)
    expect(confirmState.show).toBe(true)
    resolveDirtyConfirm(false)
    expect(await second).toBe(false)
  } finally {
    host._stopGuard()
  }
})
