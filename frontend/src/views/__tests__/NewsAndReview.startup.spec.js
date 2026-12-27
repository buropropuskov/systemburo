import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { apiRequest } from '@/api/client'
import RefreshButton from '@/components/RefreshButton.vue'
import TheHeader from '@/components/TheHeader/TheHeader.vue'
import bus from '@/eventBus'
import eventStream, { __resetForTests } from '@/services/eventStream'
import NewsAndReview from '../NewsAndReview.vue'

vi.mock('@/api/client', () => ({ apiRequest: vi.fn(), API_BASE_URL: '/api' }))

// Настоящий eventStream, включая resync при открытии и повторное получение билета.
let source
let wrapper
class TestSource {
  constructor() {
    source = this
  }
  addEventListener(type, handler) {
    this[type] = handler
  }
  close() {
    this.closed = true
  }
  refresh() {
    this.onmessage({ data: JSON.stringify({ scope: 'news', type: 'news.refresh' }) })
  }
}

const response = body => ({ ok: true, json: async () => body })
function request(path) {
  if (path === '/events/ticket') return response({ ticket: 'sample' })
  if (path === '/news') return response([])
  if (path === '/announcements/active') return response(null)
  throw new Error('Неожиданный запрос ' + path)
}

function expectLoads(count) {
  for (const path of ['/news', '/announcements/active']) {
    expect(apiRequest.mock.calls.filter(([url]) => url === path)).toHaveLength(count)
  }
}

async function mountView() {
  wrapper = shallowMount(NewsAndReview)
  await flushPromises()
}

function leave() {
  wrapper.unmount()
  wrapper = null
}

beforeEach(() => {
  setActivePinia(createPinia())
  __resetForTests()
  source = null
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  vi.stubGlobal('EventSource', TestSource)
  apiRequest.mockReset().mockImplementation(request)
})

afterEach(() => {
  if (wrapper) leave()
  __resetForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Новости при подключении к событиям', () => {
  it('шапка и новости показывают одно объявление без второго запроса', async () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    const global = { mocks: { $route: { path: '/news' }, $bus: bus } }
    apiRequest.mockImplementation(path => path === '/announcements/active' ? response({ id: 21 }) : request(path))
    const header = shallowMount(TheHeader, { global })
    try {
      wrapper = shallowMount(NewsAndReview, { global })
      await flushPromises()
      source.onopen()
      await flushPromises()
      expectLoads(1)
      expect(header.vm.activeAnnouncement?.id).toBe(21)
      expect(wrapper.vm.activeAnnouncement?.id).toBe(21)
      apiRequest.mockImplementation(request)
      source.refresh()
      await vi.advanceTimersByTimeAsync(500)
      expectLoads(2)
      expect(header.vm.activeAnnouncement).toBeNull()
    } finally { header.unmount() }
  })

  it('первое открытие через 76 мс загружает обе ленты один раз и сохраняет настоящее событие', async () => {
    await mountView()
    expect(wrapper.vm.loadingNews).toBe(true)
    await vi.advanceTimersByTimeAsync(76)
    expectLoads(0)
    source.onopen()
    await flushPromises()
    expectLoads(1)
    expect(wrapper.vm.loadingNews).toBe(false)
    source.refresh()
    await vi.advanceTimersByTimeAsync(500)
    expectLoads(2)
  })

  it('с уже открытым потоком сразу читает данные и обновляет их вручную', async () => {
    eventStream.connect()
    await flushPromises()
    source.onopen()
    await mountView()
    expectLoads(1)
    wrapper.getComponent(RefreshButton).vm.$emit('refresh')
    await flushPromises()
    expectLoads(2)
    leave()
    source.refresh()
    await flushPromises()
    expectLoads(2)
    expect(source.closed).not.toBe(true)
    eventStream.disconnect()
    expect(source.closed).toBe(true)
  })

  it('при отказе билета не ждёт таймера и сверяет данные после восстановления', async () => {
    apiRequest.mockResolvedValueOnce({ ok: false })
    await mountView()
    expectLoads(1)
    await vi.advanceTimersByTimeAsync(1000)
    expectLoads(1)
    source.onopen()
    await flushPromises()
    expectLoads(2)
  })

  it('при зависшем подключении стартует по таймеру, позднее открытие и переподключение не теряются', async () => {
    await mountView()
    await vi.advanceTimersByTimeAsync(300)
    expectLoads(1)
    source.onopen()
    await flushPromises()
    expectLoads(2)
    const old = source
    old.reconnect()
    await flushPromises()
    expect(old.closed).toBe(true)
    source.onopen()
    await flushPromises()
    expectLoads(3)
  })

  it('ручной запрос до открытия потока отменяет ожидание, поздний resync ждёт обеих загрузок', async () => {
    await mountView()
    let finish
    apiRequest.mockImplementation(path => path === '/announcements/active'
      ? new Promise(resolve => { finish = resolve })
      : request(path))
    wrapper.getComponent(RefreshButton).vm.$emit('refresh')
    await flushPromises()
    expectLoads(1)
    source.onopen()
    await vi.advanceTimersByTimeAsync(500)
    expectLoads(1)
    apiRequest.mockImplementation(request)
    finish(response(null))
    await flushPromises()
    expectLoads(2)
  })

  it('уход до открытия снимает ожидание, закрывает поток и не начинает загрузку', async () => {
    await mountView()
    leave()
    expect(source.closed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    source.onopen()
    await vi.advanceTimersByTimeAsync(500)
    expectLoads(0)
  })

  it('не применяет поздние ответы, не открывает запись и не запускает отложенную сверку после ухода', async () => {
    await mountView()
    const vm = wrapper.vm
    const open = vi.spyOn(vm, 'openFromSearchLink')
    const finish = {}
    apiRequest.mockImplementation(path => ({
      ok: true,
      json: () => new Promise(resolve => { finish[path] = resolve }),
    }))
    source.onopen()
    await flushPromises()
    wrapper.getComponent(RefreshButton).vm.$emit('refresh')
    leave()
    finish['/news']([{ id: 1 }])
    finish['/announcements/active']({ id: 2 })
    await flushPromises()
    expect(vm.newsItems).toEqual([])
    expect(vm.activeAnnouncement).toBeNull()
    expect(open).not.toHaveBeenCalled()
    expectLoads(1)
  })
})
