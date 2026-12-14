import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

const key = 'buro.session.event'
let sync, stop, change, channel
const event = 'out:11111111-2222-4333-8444-555555555555'

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('BroadcastChannel', class {
    constructor() { channel = this }
    close = vi.fn()
    postMessage = vi.fn()
  })
  sync = await import('../sessionSync')
  change = vi.fn()
  stop = sync.observeSession(change)
})

afterEach(() => {
  stop?.()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('События общего браузера', () => {
  it('передаёт только случайную метку и запрещает восстановление после перезагрузки до явного входа', async () => {
    sync.beginLogout()
    expect(localStorage.getItem(key)).toMatch(/^out:[a-f0-9-]{36}$/)
    expect(channel.postMessage).toHaveBeenCalledWith(localStorage.getItem(key))
    expect(change).not.toHaveBeenCalled()
    vi.resetModules()
    sessionStorage.clear()
    const fresh = await import('../sessionSync')
    expect(fresh.sessionBlocked()).toBe(true)
    fresh.announceLogin()
    expect(fresh.sessionBlocked()).toBe(false)
    expect(localStorage.getItem(key)).toMatch(/^in:/)
  })
  it.each(['out', 'in'])('закрывает старую вкладку один раз при %s даже при двух каналах', kind => {
    const marker = event.replace('out', kind)
    localStorage.setItem(key, marker)
    channel.onmessage({ data: marker })
    window.dispatchEvent(new StorageEvent('storage', { key }))
    expect(change).toHaveBeenCalledTimes(1)
    expect(sync.sessionBlocked()).toBe(true)
    sync.announceLogin()
    channel.onmessage({ data: marker })
    expect(change).toHaveBeenCalledTimes(1)
    expect(sync.sessionBlocked()).toBe(false)
  })
  it('сверяет пропущенное событие при возврате на вкладку и снимает слушатели', () => {
    const stamp = sync.sessionStamp()
    localStorage.setItem(key, event)
    expect(sync.sessionStamp()).not.toBe(stamp)
    window.dispatchEvent(new Event('pageshow'))
    window.dispatchEvent(new Event('focus'))
    expect(change).toHaveBeenCalledTimes(1)
    stop()
    stop = null
    localStorage.setItem(key, event.replace('out', 'in'))
    window.dispatchEvent(new Event('focus'))
    expect(change).toHaveBeenCalledTimes(1)
    expect(channel.close).toHaveBeenCalledOnce()
  })
  it('при запрете хранилища доступен явный вход и выход через канал', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw Error() })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error() })
    expect(sync.sessionBlocked()).toBe(true)
    sync.announceLogin()
    expect(sync.sessionBlocked()).toBe(false)
    channel.onmessage({ data: event })
    expect(sync.sessionBlocked()).toBe(true)
    expect(change).toHaveBeenCalledOnce()
  })
})
