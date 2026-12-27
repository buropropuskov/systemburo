import { afterEach, describe, expect, it, vi } from 'vitest'
import { doFetch } from '../transport'

describe('Отмена загрузки при навигации', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('сохраняет отдельный таймаут на каждую попытку и общий сигнал ухода', async () => {
    vi.useFakeTimers()
    const visit = new AbortController()
    const options = { signal: visit.signal, keepDefaultTimeout: true }
    const fetch = vi.fn((_, { signal }) => new Promise((resolve, reject) => {
      signal.throwIfAborted()
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    vi.stubGlobal('fetch', fetch)
    const first = doFetch('/organizations', options)
    vi.advanceTimersByTime(10000)
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    expect(visit.signal.aborted).toBe(false)
    const second = doFetch('/organizations', options)
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(false)
    expect(fetch.mock.calls[1][1]).not.toHaveProperty('keepDefaultTimeout')
    visit.abort()
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    await expect(doFetch('/organizations', options)).rejects.toMatchObject({ name: 'AbortError' })
    expect(vi.getTimerCount()).toBe(0)
  })
})
