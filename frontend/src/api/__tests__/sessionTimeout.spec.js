import { describe, expect, it, vi } from 'vitest'
import { apiRequest } from '../client'
import { getSessionTimeout, reportSessionActivity, confirmSessionPresence, extendSession } from '../sessionTimeout'

vi.mock('../client', () => ({ apiRequest: vi.fn() }))

describe('Сроки сеанса через общий клиент', () => {
  it.each([
    [getSessionTimeout, 'GET', '/auth/session'],
    [reportSessionActivity, 'POST', '/auth/session/activity'],
    [confirmSessionPresence, 'POST', '/auth/session/confirm'],
    [extendSession, 'POST', '/auth/session/extend'],
  ])('использует %s для %s %s без передачи клиентских часов', async (request, method, path) => {
    const data = {
      server_time: '2031-02-01T04:30:00Z', expires_at: '2031-02-01T20:30:00Z',
      idle_warning_at: null, idle_expires_at: null, warning_minutes: 10, grace_minutes: 5,
    }
    apiRequest.mockResolvedValueOnce({ ok: true, json: async () => data })
    const { signal } = new AbortController()
    await expect(request(signal)).resolves.toEqual(data)
    expect(apiRequest).toHaveBeenLastCalledWith(path, expect.objectContaining({
      method, signal, localServerErrors: true, silent403: true,
    }))
    expect(apiRequest.mock.lastCall[1].body).toBe(method === 'POST' ? '{}' : undefined)
  })

  it('не показывает технический ответ сервера как результат продления', async () => {
    apiRequest.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ message: 'unavailable' }) })
    await expect(extendSession()).rejects.toThrow('Не удалось проверить сеанс')
  })
})
