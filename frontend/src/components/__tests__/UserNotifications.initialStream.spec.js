import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { apiRequest, apiRequestRaw } from '@/api/client'
import eventStream, { __resetForTests } from '@/services/eventStream'
import { useAuthStore } from '@/stores/auth'
import UserNotifications from '../UserNotifications.vue'

vi.mock('@/api/client', () => ({ apiRequest: vi.fn(), apiRequestRaw: vi.fn(), API_BASE_URL: '/api' }))

// Подменяем транспорт. Начальный resync и очередь событий остаются штатными.
let source
let wrapper
class TestSource {
  constructor() { source = this }
  addEventListener(type, handler) { this[type] = handler }
  close() { this.closed = true }
  notify() {
    this.onmessage({ data: JSON.stringify({ scope: 'notifications', type: 'notification.new' }) })
  }
}

const response = body => ({ ok: true, json: async () => body })
const page = (unread, data = []) => response({
  success: true, data, meta: { total: data.length, unread_count: unread },
})
const token = (user_id, seq = 0) => 'ui.' + btoa(JSON.stringify({ user_id, seq })) + '.test'
const list = '/notifications?limit=20&offset=0&filter='

async function mountPanel() {
  wrapper = mount(UserNotifications)
  await flushPromises()
}

function leave() {
  wrapper.unmount()
  wrapper = null
}

beforeEach(() => {
  setActivePinia(createPinia())
  useAuthStore().token = token(1)
  __resetForTests()
  source = null
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.stubGlobal('EventSource', TestSource)
  apiRequest.mockReset().mockResolvedValue(response({ ticket: 'sample' }))
  apiRequestRaw.mockReset().mockResolvedValue(page(0))
})

afterEach(() => {
  if (wrapper) leave()
  __resetForTests()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Уведомления в шапке при подключении к событиям', () => {
  it('первый resync обновляет счётчик одним чтением, следующее событие обновляет его снова', async () => {
    apiRequestRaw.mockResolvedValueOnce(page(2)).mockResolvedValueOnce(page(3))
    await mountPanel()
    await vi.advanceTimersByTimeAsync(76)
    expect(apiRequestRaw).not.toHaveBeenCalled()
    source.onopen()
    await vi.advanceTimersByTimeAsync(300)
    expect(apiRequestRaw.mock.calls).toEqual([[list + 'all']])
    expect(wrapper.emitted('update:unread-count')).toEqual([[2]])
    source.notify()
    await flushPromises()
    expect(apiRequestRaw).toHaveBeenCalledTimes(2)
    expect(wrapper.vm.unreadCount).toBe(3)
  })

  it('сохраняет событие, пришедшее пока первое чтение ещё не завершилось', async () => {
    let finish
    apiRequestRaw.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce(page(2))
    await mountPanel()
    source.onopen()
    source.notify()
    await flushPromises()
    expect(apiRequestRaw).toHaveBeenCalledTimes(1)
    finish(page(1))
    await flushPromises()
    expect(apiRequestRaw).toHaveBeenCalledTimes(2)
    expect(wrapper.vm.unreadCount).toBe(2)
  })

  it('при зависшем подключении читает через 300 мс и сверяется при позднем открытии и переподключении', async () => {
    await mountPanel()
    await vi.advanceTimersByTimeAsync(299)
    expect(apiRequestRaw).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(apiRequestRaw).toHaveBeenCalledTimes(1)
    source.onopen()
    await flushPromises()
    expect(apiRequestRaw).toHaveBeenCalledTimes(2)
    source.reconnect()
    await flushPromises()
    expect(wrapper.vm.sseConnected).toBe(false)
    source.onopen()
    await vi.advanceTimersByTimeAsync(30000)
    expect(apiRequestRaw).toHaveBeenCalledTimes(3)
  })

  it('открытие панели и смена фильтра не ждут старта потока, resync использует новый фильтр', async () => {
    await mountPanel()
    await wrapper.setProps({ show: true })
    expect(apiRequestRaw.mock.calls).toEqual([[list + 'all']])
    await wrapper.get('[data-testid="notif-filter-unread"]').trigger('click')
    await vi.advanceTimersByTimeAsync(301)
    expect(apiRequestRaw.mock.calls).toEqual([[list + 'all'], [list + 'unread']])
    source.onopen()
    await flushPromises()
    expect(apiRequestRaw).toHaveBeenCalledTimes(3)
    expect(apiRequestRaw).toHaveBeenLastCalledWith(list + 'unread')
  })

  it('при открытом потоке читает сразу и не применяет ответ прежнего владельца', async () => {
    eventStream.connect()
    await flushPromises()
    source.onopen()
    let finish
    apiRequestRaw.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce(page(1, [{ id: 2 }]))
    await mountPanel()
    expect(apiRequestRaw).toHaveBeenCalledTimes(1)
    useAuthStore().token = token(2)
    await flushPromises()
    useAuthStore().token = token(2, 1)
    finish(page(5, [{ id: 1 }]))
    await flushPromises()
    expect(apiRequestRaw).toHaveBeenCalledTimes(2)
    expect(wrapper.vm.notifications).toEqual([{ id: 2 }])
    expect(wrapper.vm.unreadCount).toBe(1)
    leave()
    expect(source.closed).not.toBe(true)
    eventStream.disconnect()
  })

  it('при выходе из режима замещения очищает список и ждёт собственный токен', async () => {
    const auth = useAuthStore()
    auth.token = 'ui.' + btoa(JSON.stringify({ user_id: 2, impersonated_by: 1 })) + '.test'
    auth.impersonation = { id: 2 }
    apiRequestRaw.mockResolvedValue(page(2, [{ id: 2 }]))
    await mountPanel()
    source.onopen()
    await flushPromises()
    expect(wrapper.vm.unreadCount).toBe(2)
    auth.impersonation = null
    await flushPromises()
    source.notify()
    await flushPromises()
    expect(apiRequestRaw).toHaveBeenCalledTimes(1)
    expect(wrapper.vm.notifications).toEqual([])
    expect(wrapper.vm.unreadCount).toBe(0)
    auth.token = token(1)
    await flushPromises()
    expect(apiRequestRaw).toHaveBeenCalledTimes(2)
  })

  it('при уходе до открытия отменяет ожидание и не запускает отложенное чтение', async () => {
    await mountPanel()
    leave()
    expect(source.closed).toBe(true)
    source.onopen()
    await vi.advanceTimersByTimeAsync(30000)
    expect(apiRequestRaw).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('при уходе во время чтения отбрасывает ответ и событие из очереди', async () => {
    let finish
    apiRequestRaw.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await mountPanel()
    const vm = wrapper.vm
    source.onopen()
    source.notify()
    leave()
    finish(page(1, [{ id: 1 }]))
    await flushPromises()
    expect(apiRequestRaw).toHaveBeenCalledTimes(1)
    expect(vm.notifications).toEqual([])
    expect(vm.unreadCount).toBe(0)
  })
})
