import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { createGatingData } from '@/components/onboarding/gatingData'
import { apiRequest } from '../client'
import { screenProfile } from '../screenProfile'

vi.mock('../client', () => ({ apiRequest: vi.fn() }))
const profile = { id: 17, user_type_code: 'security', is_banned: false, first_name: 'Тест', email: 'не нужно' }
const ok = data => ({ ok: true, json: async () => data })
const token = (id, sid = 1) => 'x.' + btoa(JSON.stringify({ user_id: id, sid })) + '.x'
let auth

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  apiRequest.mockReset().mockResolvedValue(ok(profile))
  auth = useAuthStore()
  auth.setTokens(token(17))
})

describe('Профиль при открытии рабочего экрана', () => {
  it('при выходе из режима замещения ждёт собственный токен', async () => {
    auth.token = 'x.' + btoa(JSON.stringify({ user_id: 3, impersonated_by: 17 })) + '.x'
    auth.impersonation = null
    expect(await screenProfile(auth, 'header')).toBeNull()
    expect(apiRequest).not.toHaveBeenCalled()
    auth.token = token(17)
    expect((await screenProfile(auth, 'header')).id).toBe(17)
    expect(apiRequest).toHaveBeenCalledTimes(1)
  })

  it('одно чтение для приложения, шапки, меню, обучения и поста даже после загрузки прав', async () => {
    const type = auth.loadUserTypeCode()
    const header = await screenProfile(auth, 'header')
    await type
    expect(header.first_name).toBe('Тест')
    expect(header).not.toHaveProperty('email')
    expect(auth.userTypeCode).toBe('security')
    expect((await screenProfile(auth, 'menu')).is_banned).toBe(false)
    const tour = createGatingData()
    expect(await tour.ensureUserType()).toBe(true)
    expect(tour.userTypeCode.value).toBe('security')
    expect((await screenProfile(auth, 'post')).id).toBe(17)
    expect(apiRequest.mock.calls).toEqual([['/users/me']])
  })

  it('повторный переход обновляет имя и не переносит результат в другой вход той же учётки', async () => {
    await screenProfile(auth, 'header')
    apiRequest.mockResolvedValue(ok({ ...profile, first_name: 'После изменения' }))
    expect((await screenProfile(auth, 'header')).first_name).toBe('После изменения')
    auth.setTokens(token(17, 2))
    await screenProfile(auth, 'post')
    expect(apiRequest).toHaveBeenCalledTimes(3)
  })

  it.each(['выход', 'другой владелец', 'другая вкладка', 'сброс'])('не применяет прежний ответ — %s', async reason => {
    let resolve
    apiRequest.mockReturnValueOnce(new Promise(done => { resolve = done }))
    const pending = auth.loadUserTypeCode()
    const header = screenProfile(auth, 'header')
    if (reason === 'выход') auth.clearTokens()
    if (reason === 'другой владелец') auth.setTokens(token(18, 2))
    if (reason === 'другая вкладка') localStorage.setItem('buro.session.event', 'in:next')
    if (reason === 'сброс') auth.resetIdentity()
    resolve(ok(profile))
    await pending
    await expect(header).resolves.toBeNull()
    expect(auth.userTypeCode).toBeNull()
  })

  it('повторяет запрос после ошибки и не показывает имя из ответа другого пользователя', async () => {
    apiRequest.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce(ok({ ...profile, id: 9 }))
    await auth.loadUserTypeCode()
    await expect(screenProfile(auth, 'header')).rejects.toThrow()
    expect((await screenProfile(auth, 'post')).id).toBe(17)
    expect(apiRequest).toHaveBeenCalledTimes(3)
  })

  it('уход с поста не мешает шапке завершить совместное чтение', async () => {
    const route = new AbortController()
    let resolve
    apiRequest.mockReturnValueOnce(new Promise(done => { resolve = done }))
    const table = screenProfile(auth, 'post', route.signal)
    const header = screenProfile(auth, 'header')
    route.abort()
    expect(apiRequest.mock.calls[0][1].signal.aborted).toBe(false)
    resolve(ok(profile))
    await expect(table).resolves.toBeNull()
    expect((await header).id).toBe(17)
    expect(apiRequest).toHaveBeenCalledOnce()
  })
})
