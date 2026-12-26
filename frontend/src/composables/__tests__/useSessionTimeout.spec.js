import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive } from 'vue'
import { useSessionTimeout } from '../useSessionTimeout'
import { getSessionTimeout, reportSessionActivity, confirmSessionPresence, extendSession } from '@/api/sessionTimeout'
import { invalidateTab } from '@/utils/sessionSync'
import { confirmIfAnyDirty, resolveDirtyConfirm } from '@/utils/dirtyTracker'

let auth, permissions, scope, listeners, peer
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/stores/permissions', () => ({ usePermissionsStore: () => permissions }))
vi.mock('@/utils/sessionSync', async importOriginal => ({
  ...await importOriginal(), invalidateTab: vi.fn(),
}))
vi.mock('@/utils/dirtyTracker', () => ({ confirmIfAnyDirty: vi.fn(), resolveDirtyConfirm: vi.fn() }))
vi.mock('@/api/sessionTimeout', () => ({
  getSessionTimeout: vi.fn(), reportSessionActivity: vi.fn(),
  confirmSessionPresence: vi.fn(), extendSession: vi.fn(),
}))

const advance = ms => vi.advanceTimersByTimeAsync(ms)
function info(expires = 3600, idle = null) {
  // Часы сервера опережают локальные на час.
  const iso = sec => new Date(Date.now() + 3600000 + sec * 1000).toISOString()
  return {
    server_time: iso(0), expires_at: iso(expires), warning_minutes: 10, grace_minutes: 5,
    idle_warning_at: idle == null ? null : iso(idle),
    idle_expires_at: idle == null ? null : iso(idle + 300),
  }
}
async function start() {
  const ui = scope.run(() => useSessionTimeout())
  await advance(0)
  return ui
}
function interact() {
  const listener = listeners.mock.calls.find(([type]) => type === 'pointerdown')[1]
  listener({ isTrusted: true })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2031-02-01T04:30:00Z'))
  vi.resetAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  auth = reactive({ token: 't', userPayload: { user_id: 7, sid: 'a' } })
  permissions = reactive({ banned: false })
  scope = effectScope()
  listeners = vi.spyOn(window, 'addEventListener')
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('BroadcastChannel', class {
    constructor() { peer = this }
    close = vi.fn()
    postMessage = vi.fn()
  })
  getSessionTimeout.mockImplementation(async () => info())
})
afterEach(() => {
  scope.stop()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Предупреждения сеанса', () => {
  it('до входа и при блокировке не запрашивает сроки', async () => {
    auth.token = null
    await start()
    permissions.banned = true
    auth.token = 'blocked'
    await nextTick()
    expect(getSessionTimeout).not.toHaveBeenCalled()
    permissions.banned = false
    await advance(0)
    expect(getSessionTimeout).toHaveBeenCalledOnce()
  })

  it('при замещении только читает сроки и закрывает вкладку по истечении', async () => {
    auth.isImpersonating = true
    getSessionTimeout.mockResolvedValueOnce(info(2, 1)).mockRejectedValueOnce(new Error())
    const ui = await start()
    interact()
    await advance(1000)
    expect(ui.state.mode).toBeNull()
    await ui.extend()
    await ui.confirm()
    await advance(1000)
    expect(getSessionTimeout).toHaveBeenCalledTimes(2)
    expect(reportSessionActivity).not.toHaveBeenCalled()
    expect(confirmSessionPresence).not.toHaveBeenCalled()
    expect(extendSession).not.toHaveBeenCalled()
    expect(invalidateTab).toHaveBeenCalledOnce()
  })

  it.each([true, false])('сверяет запоздалый ответ один раз, другая вкладка продлила сеанс — %s', async renewed => {
    let finish, verify
    const old = info(2)
    getSessionTimeout.mockResolvedValueOnce(old)
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockReturnValueOnce(new Promise(resolve => { verify = resolve }))
    const ui = await start()
    window.dispatchEvent(new Event('focus'))
    await advance(2000)
    peer.onmessage({ data: 'changed' })
    finish(old)
    await advance(0)
    expect(ui.state.verifying).toBe(true)
    expect(invalidateTab).not.toHaveBeenCalled()
    if (!renewed) peer.onmessage({ data: 'changed' })
    verify(info(renewed ? 3600 : -1))
    await advance(0)
    expect(ui.state.verifying).toBe(!renewed)
    expect(invalidateTab).toHaveBeenCalledTimes(renewed ? 0 : 1)
    expect(getSessionTimeout).toHaveBeenCalledTimes(3)
  })

  it('личный режим не записывает активность, продление выполняется только по кнопке', async () => {
    getSessionTimeout.mockResolvedValue(info(602))
    const ui = await start()
    interact()
    await advance(2000)
    expect(reportSessionActivity).not.toHaveBeenCalled()
    expect(ui.state).toMatchObject({ mode: 'renew', timeRemaining: 600, maxTime: 600 })
    expect(extendSession).not.toHaveBeenCalled()
    extendSession.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(info())
    await ui.extend()
    expect(ui.state.mode).toBe('renew')
    expect(ui.state.error).toContain('соединение')
    await Promise.all([ui.extend(), ui.extend()])
    expect(extendSession).toHaveBeenCalledTimes(2)
    expect(ui.state.mode).toBeNull()
    expect(peer.postMessage).toHaveBeenCalledWith('changed')
  })

  it('не чаще 15 секунд передаёт ввод, включая последнюю накопленную активность', async () => {
    getSessionTimeout.mockImplementation(async () => info(3600, 1800))
    reportSessionActivity.mockImplementation(async () => info(3600, 1800))
    await start()
    interact()
    await advance(2000)
    interact()
    interact()
    await advance(12999)
    expect(reportSessionActivity).toHaveBeenCalledOnce()
    await advance(1)
    expect(reportSessionActivity).toHaveBeenCalledTimes(2)
    await advance(16000)
    expect(reportSessionActivity).toHaveBeenCalledTimes(2)
  })

  it('скрытая вкладка, возврат, фокус и синтетический ввод не считаются активностью', async () => {
    getSessionTimeout.mockImplementation(async () => info(3600, 1800))
    await start()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    interact()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pointerdown'))
    await advance(16000)
    expect(reportSessionActivity).not.toHaveBeenCalled()
    expect(getSessionTimeout.mock.calls.length).toBeGreaterThan(1)
  })

  it('при двух предупреждениях выбирает ближайшее, бездействие снимает только подтверждение', async () => {
    getSessionTimeout.mockResolvedValueOnce(info(480, 0))
    const ui = await start()
    expect(ui.state).toMatchObject({ mode: 'idle', maxTime: 300, timeRemaining: 300 })
    interact()
    await ui.extend()
    expect(extendSession).not.toHaveBeenCalled()
    expect(reportSessionActivity).not.toHaveBeenCalled()
    confirmSessionPresence.mockResolvedValueOnce(info(480, 1800))
    await ui.confirm()
    expect(ui.state).toMatchObject({ mode: 'renew', timeRemaining: 480 })
    expect(confirmSessionPresence).toHaveBeenCalledOnce()
  })

  it('при подтверждении из другой вкладки сверяется с сервером и не отправляет ничего в ответ', async () => {
    getSessionTimeout.mockResolvedValueOnce(info(240, 0))
    const ui = await start()
    expect(ui.state.mode).toBe('renew')
    peer.onmessage({ data: 'changed' })
    await advance(0)
    expect(getSessionTimeout).toHaveBeenCalledTimes(2)
    expect(ui.state.mode).toBeNull()
    expect(peer.postMessage).not.toHaveBeenCalled()
    expect(reportSessionActivity).not.toHaveBeenCalled()
  })

  it('отбрасывает запоздалый результат после смены сеанса и не перезапускает часы при ротации', async () => {
    let finish
    getSessionTimeout.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const ui = await start()
    auth.userPayload = { user_id: 8, sid: 'b' }
    await advance(0)
    expect(getSessionTimeout.mock.calls[0][0].aborted).toBe(true)
    auth.token = 'rotated'
    finish(info(-5))
    await advance(0)
    expect(getSessionTimeout).toHaveBeenCalledTimes(2)
    expect(invalidateTab).not.toHaveBeenCalled()
    expect(ui.state.mode).toBeNull()
  })

  it('при пробуждении после дедлайна скрывает данные до сверки и принимает продление соседней вкладки', async () => {
    let finish
    getSessionTimeout.mockResolvedValueOnce(info(100)).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const ui = await start()
    vi.setSystemTime(Date.now() + 120000)
    window.dispatchEvent(new Event('pageshow'))
    expect(ui.state.verifying).toBe(true)
    finish(info())
    await advance(0)
    expect(ui.state.verifying).toBe(false)
    expect(invalidateTab).not.toHaveBeenCalled()
  })

  it('повторяет первый запрос при обрыве, после истечения без подтверждения закрывает вкладку', async () => {
    getSessionTimeout.mockRejectedValueOnce(new Error()).mockImplementationOnce(async () => info(2))
      .mockRejectedValueOnce(new Error())
    const ui = await start()
    await advance(5000)
    expect(ui.state.timeRemaining).toBe(2)
    await advance(2000)
    expect(ui.state.verifying).toBe(true)
    expect(invalidateTab).toHaveBeenCalledOnce()
    expect(resolveDirtyConfirm).toHaveBeenCalledWith(false)
    expect(extendSession).not.toHaveBeenCalled()
  })

  it('даёт отменить ручной выход при неподанной заявке, не продлевая срок', async () => {
    getSessionTimeout.mockResolvedValueOnce(info(42))
    const ui = await start()
    const leave = vi.fn()
    confirmIfAnyDirty.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await ui.logout(leave)
    expect(leave).not.toHaveBeenCalled()
    expect(ui.state).toMatchObject({ leaving: false, mode: 'renew', timeRemaining: 42 })
    await ui.logout(leave)
    expect(leave).toHaveBeenCalledOnce()
    expect(extendSession).not.toHaveBeenCalled()
  })
})
