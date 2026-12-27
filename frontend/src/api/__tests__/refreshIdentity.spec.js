import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { watch } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { useAuthStore } from '@/stores/auth'
import { usePermissionsStore } from '@/stores/permissions'
import { screenProfile } from '../screenProfile'
import { announceLogin, beginLogout, sessionBlocked } from '@/utils/sessionSync'
import { apiRequest, tryRestoreSession } from '../client'

vi.mock('@/router', () => ({
  default: { push: vi.fn(), currentRoute: { value: { path: '/test' } } },
}))

const token = (claims = {}) => 'ui.' + btoa(JSON.stringify({
  user_id: 7, session_user_id: 7, sid: 'a', ...claims,
})) + '.test'
const reply = (status, data) => new Response(JSON.stringify({ success: status === 200, data }), { status })
const renewed = (claims) => reply(200, { token: token(claims) })
const post = () => apiRequest('/test', { method: 'POST', body: '{}' })

function pending() {
  let finish
  const promise = new Promise((resolve) => { finish = resolve })
  return { promise, finish }
}

describe('Принадлежность ответа /refresh-token', () => {
  let auth, request
  beforeEach(() => {
    setActivePinia(createPinia())
    auth = useAuthStore()
    auth.setTokens(token())
    announceLogin()
    request = vi.fn()
    vi.stubGlobal('fetch', request)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    announceLogin()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('восстанавливает из cookie после F5 без маркера в памяти', async () => {
    auth.clearTokens()
    request.mockResolvedValueOnce(renewed())
    expect(await tryRestoreSession()).toBe(true)
    expect(auth.token).toBe(token())
  })

  it.each([
    { user_id: 8, session_user_id: 8 },
    { session_user_id: 8 },
    { sid: 'b' },
    { sid: undefined },
    { impersonated_by: 8 },
  ])('при расхождении %j блокирует вкладку без установки токена и повтора POST', async (claims) => {
    request.mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(renewed(claims))
    const install = vi.spyOn(auth, 'setTokens')
    expect((await post()).status).toBe(401)
    expect(install).not.toHaveBeenCalled()
    expect(sessionBlocked()).toBe(true)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('не применяет нечитаемый маркер к действующему сеансу', async () => {
    request.mockResolvedValueOnce(reply(200, { token: 'unreadable' }))
    expect(await tryRestoreSession()).toBe(false)
    expect(auth.token).toBe(token())
  })

  it('не завершает сеанс при обрыве связи', async () => {
    request.mockRejectedValueOnce(new TypeError('offline'))
    expect(await tryRestoreSession()).toBe(false)
    expect(sessionBlocked()).toBe(false)
    expect(auth.token).toBe(token())
  })

  it('после возврата на том же экране шапка и тип аккаунта получают один профиль', async () => {
    auth.setTokens(token({ user_id: 8, impersonated_by: 7 }))
    auth.impersonation = { id: 8 }
    const permissions = usePermissionsStore()
    const reload = vi.spyOn(permissions, 'fetchPermissions').mockResolvedValue(true)
    const profile = pending()
    const reads = vi.fn(() => profile.promise)
    request.mockImplementation(url => url.endsWith('/refresh-token') ? renewed() : reads())
    let header
    const stop = watch(() => auth.token, () => { header = screenProfile(auth, 'header') })
    try {
      const restored = auth.endImpersonation({ recordExit: false })
      await flushPromises()
      profile.finish(reply(200, { id: 7, user_type_code: 'admin', first_name: 'Тест' }))
      expect(await restored).toBe(true)
      expect(await header).toMatchObject({ id: 7, first_name: 'Тест' })
      expect(auth.userTypeCode).toBe('admin')
      expect(reload).toHaveBeenCalledWith(true)
      expect(reads).toHaveBeenCalledTimes(1)
    } finally {
      stop()
    }
  })

  it.each(['a', undefined])('возврат к владельцу только явный, sid=%s', async (sid) => {
    auth.setTokens(token({ user_id: 8, impersonated_by: 7, sid }))
    request.mockResolvedValueOnce(renewed())
    expect(await tryRestoreSession()).toBe(false)
    expect(request).not.toHaveBeenCalled()
    expect(await tryRestoreSession({ returnToActor: true })).toBe(true)
    expect(auth.token).toBe(token())
  })

  it.each([{ user_id: 9, session_user_id: 9 }, { sid: 'b' }])('возврат отклоняет другую сессию %j', async (claims) => {
    const target = token({ user_id: 8, impersonated_by: 7 })
    auth.setTokens(target)
    request.mockResolvedValueOnce(renewed(claims))
    expect(await tryRestoreSession({ returnToActor: true })).toBe(false)
    expect(auth.token).toBe(target)
    expect(sessionBlocked()).toBe(true)
  })

  it('после начала выхода не восстанавливает cookie и не повторяет запросы', async () => {
    beginLogout()
    request.mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(429))
    expect(await tryRestoreSession()).toBe(false)
    expect((await post()).status).toBe(401)
    expect((await post()).status).toBe(429)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('игнорирует обновление, если выход начался при чтении тела', async () => {
    const body = pending()
    const json = vi.fn(() => body.promise)
    request.mockResolvedValueOnce({ ok: true, json })
    const restored = tryRestoreSession()
    await vi.waitFor(() => expect(json).toHaveBeenCalledOnce())
    beginLogout()
    body.finish({ token: token({ seq: 2 }) })
    expect(await restored).toBe(false)
    expect(auth.token).toBe(token())
  })

  it.each([429, 500])('выход отменяет отложенный повтор после %i', async (status) => {
    vi.useFakeTimers()
    request.mockResolvedValueOnce(reply(status))
    const result = status === 429 ? post() : tryRestoreSession()
    await vi.advanceTimersByTimeAsync(0)
    beginLogout()
    await vi.advanceTimersByTimeAsync(7000)
    if (status === 429) expect((await result).status).toBe(429)
    else expect(await result).toBe(false)
    expect(request).toHaveBeenCalledOnce()
  })

  it('не повторяет POST при смене сеанса сразу после установки токена', async () => {
    request.mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(renewed({ seq: 2 }))
    const switched = token({ sid: 'b' })
    vi.spyOn(auth, 'setTokens').mockImplementationOnce(() => { auth.token = switched })
    expect((await post()).status).toBe(401)
    expect(auth.token).toBe(switched)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each([200, 401])('старый ответ %i не сбрасывает новое ожидание при повторном входе', async (status) => {
    const first = pending()
    const second = pending()
    request.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const previous = tryRestoreSession()
    beginLogout()
    announceLogin()
    const current = tryRestoreSession()
    expect(request).toHaveBeenCalledTimes(2)
    first.finish(status === 200 ? renewed({ sid: 'old' }) : reply(status))
    expect(await previous).toBe(false)
    expect(sessionBlocked()).toBe(false)
    const joined = tryRestoreSession()
    expect(request).toHaveBeenCalledTimes(2)
    second.finish(renewed({ seq: 2 }))
    expect(await Promise.all([current, joined])).toEqual([true, true])
    expect(auth.token).toBe(token({ seq: 2 }))
  })

  it('поздний ответ остаётся устаревшим и после возврата к прежней учётке', async () => {
    const first = pending()
    request.mockReturnValueOnce(first.promise).mockResolvedValueOnce(renewed())
    const previous = tryRestoreSession()
    auth.setTokens(token({ user_id: 8, impersonated_by: 7 }))
    expect(await tryRestoreSession({ returnToActor: true })).toBe(true)
    first.finish(renewed({ seq: 1 }))
    expect(await previous).toBe(false)
    expect(auth.token).toBe(token())
    expect(sessionBlocked()).toBe(false)
  })
})
