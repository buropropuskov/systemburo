import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { getMyPermissions } from '@/api/permissions'
import { usePermissionsStore } from '../permissions'

let auth
vi.mock('../auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/api/permissions', () => ({ getMyPermissions: vi.fn() }))

const elevated = {
  mode: 'admin',
  permissions: [{ key: 'page.center', value: 'allow', source: 'role' }],
  denied: ['page.settings'],
}
const ordinary = { mode: 'normal', permissions: [] }

function delayResponse() {
  let resolve
  const pending = new Promise(done => { resolve = done })
  getMyPermissions.mockReturnValueOnce(pending)
  return resolve
}

describe('Срок жизни прав меню', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    getMyPermissions.mockReset()
    auth = {
      token: 'first',
      userPayload: { sid: 'a', session_user_id: 1, user_id: 1 },
      impersonation: null,
    }
    store = usePermissionsStore()
  })

  it('очистка отбрасывает запоздалый ответ даже для того же сеанса', async () => {
    const finish = delayResponse()
    const previous = store.fetchPermissions()
    store.clearPermissions()
    expect(store.inflight).toBeNull()
    finish(elevated)
    await previous
    expect(store.loaded).toBe(false)
    expect(store.hasPermission('page.center')).toBe(false)
    expect(store.permissions).toEqual({})
    expect(store.fetchedAt).toBe(0)
  })

  it('старый запрос не снимает защиту от повторной загрузки нового', async () => {
    const finishOld = delayResponse()
    const previous = store.fetchPermissions()
    store.clearPermissions()
    const finishNew = delayResponse()
    const current = store.fetchPermissions()
    finishOld(elevated)
    await previous
    const parallel = store.fetchPermissions()
    expect(getMyPermissions).toHaveBeenCalledTimes(2)
    expect(store.loaded).toBe(false)
    finishNew(ordinary)
    await Promise.all([current, parallel])
    expect(store.loaded).toBe(true)
    expect(store.inflight).toBeNull()
  })

  it.each([
    ['новый вход той же учётки', () => { auth.userPayload.sid = 'b' }],
    ['смена пользователя', () => { auth.userPayload.user_id = 2 }],
    ['смена владельца сеанса', () => { auth.userPayload.session_user_id = 2 }],
    ['работа от чужого имени', () => { auth.userPayload.impersonated_by = 2 }],
    ['смена целевой учётки', () => { auth.impersonation = { id: 2 } }],
  ])('%s сбрасывает кэш и отделяет запросы', async (_, change) => {
    getMyPermissions.mockResolvedValueOnce(elevated)
    await store.fetchPermissions()
    expect(store.hasPermission('page.center')).toBe(true)
    const finish = delayResponse()
    const previous = store.fetchPermissions(true)
    change()
    getMyPermissions.mockResolvedValueOnce(ordinary)
    const current = store.fetchPermissions()
    expect(store.loaded).toBe(false)
    expect(store.hasPermission('page.center')).toBe(false)
    expect(store.denied.size).toBe(0)
    expect(getMyPermissions).toHaveBeenCalledTimes(3)
    await current
    finish({ mode: 'banned', banned: true, banReason: 'Старая блокировка' })
    await previous
    expect(store.loaded).toBe(true)
    expect(store.mode).toBe('normal')
    expect(store.banned).toBe(false)
    expect(store.banReason).toBeNull()
  })

  it('после нового входа ошибка загрузки не возвращает свежий кэш прежней учётки', async () => {
    getMyPermissions.mockResolvedValueOnce(elevated)
    await store.fetchPermissions()
    auth.userPayload.sid = 'b'
    getMyPermissions.mockRejectedValueOnce(new Error('Нет соединения'))
    await store.fetchPermissions()
    expect(getMyPermissions).toHaveBeenCalledTimes(2)
    expect(store.loaded).toBe(false)
    expect(store.permissions).toEqual({})
    expect(store.permissionSource('page.center')).toBeNull()
    expect(store.hasPermission('page.center')).toBe(false)
  })

  it('игнорирует ответ после выхода без следующего запроса', async () => {
    const finish = delayResponse()
    const previous = store.fetchPermissions()
    auth.token = null
    auth.userPayload = null
    finish(elevated)
    await previous
    expect(store.loaded).toBe(false)
    expect(store.inflight).toBeNull()
    expect(store.hasPermission('page.center')).toBe(false)
  })

  it('обычное продление сохраняет текущий запрос и свежий кэш', async () => {
    const finish = delayResponse()
    const pending = store.fetchPermissions()
    auth.token = 'second'
    const parallel = store.fetchPermissions()
    finish(elevated)
    await Promise.all([pending, parallel])
    auth.token = 'third'
    await store.fetchPermissions()
    expect(getMyPermissions).toHaveBeenCalledTimes(1)
    expect(store.hasPermission('page.center')).toBe(true)
  })
})
