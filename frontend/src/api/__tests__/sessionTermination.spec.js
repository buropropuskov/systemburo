import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { onUnmounted, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { apiRequest } from '../client'
import sessionExit from '@/sessionExit'
import { useAuthStore } from '@/stores/auth'
import { useSessionTimeout } from '@/composables/useSessionTimeout'
import { announceLogin, sessionBlocked } from '@/utils/sessionSync'
import { registerDirtyTracker, hasAnyDirty, confirmIfAnyDirty, confirmState, resolveDirtyConfirm } from '@/utils/dirtyTracker'

vi.mock('@/router', () => ({
  default: { push: vi.fn(), currentRoute: { value: { path: '/new-application' } } },
}))
vi.mock('@/stores/onboarding', () => ({ useOnboardingStore: () => ({ reset: vi.fn() }) }))

let auth, request, wrapper
const reply = (status, data) => new Response(JSON.stringify({ success: status === 200, data }), {
  status, headers: { 'Content-Type': 'application/json' },
})
const token = sid => 'x.' + btoa(JSON.stringify({ user_id: 7, sid })) + '.x'
const settle = async ms => {
  await vi.advanceTimersByTimeAsync(ms)
  await flushPromises()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2031-02-01T04:30:00Z'))
  localStorage.clear()
  sessionStorage.clear()
  announceLogin()
  setActivePinia(createPinia())
  auth = useAuthStore()
  auth.setTokens(token('a'))
  request = vi.fn()
  vi.stubGlobal('fetch', request)
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  resolveDirtyConfirm(false)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it.each(['401', 'timeout'])('при истечении и refresh %s снимает форму до перехода на вход', async failure => {
  const dirtyAtNavigation = []
  const visible = ref(true)
  const push = async () => {
    dirtyAtNavigation.push(hasAnyDirty())
    visible.value = false
  }
  let finish
  request.mockResolvedValueOnce(reply(200, {
    server_time: new Date().toISOString(), expires_at: new Date(Date.now() + 2000).toISOString(),
    warning_minutes: 10, idle_warning_at: null, idle_expires_at: null,
  })).mockResolvedValueOnce(reply(401))
    .mockReturnValueOnce(failure === '401' ? Promise.resolve(reply(401)) : new Promise(resolve => { finish = resolve }))
  wrapper = mount({
    mixins: [sessionExit],
    components: {
      DirtyForm: {
        setup() { onUnmounted(registerDirtyTracker(() => true)) },
        template: '<input value="draft">',
      },
    },
    methods: { closeGlobalSearch() {} },
    setup() { return { visible, clock: useSessionTimeout().state } },
    template: '<DirtyForm v-if="visible && !sessionClosing" />',
  }, { global: { mocks: { $route: { path: '/new-application' }, $router: { push } } } })
  await settle(0)
  expect(hasAnyDirty()).toBe(true)
  const decision = confirmIfAnyDirty()
  await settle(2000)
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/auth/session', '/api/auth/session', '/api/refresh-token'])
  if (failure === 'timeout') {
    expect(wrapper.vm.clock.verifying).toBe(true)
    await settle(10000)
    expect(request.mock.calls[2][1].signal.aborted).toBe(true)
    finish(reply(200, { token: token('a') }))
    await settle(0)
  }
  expect(auth.token).toBeNull()
  expect(sessionBlocked()).toBe(true)
  expect(wrapper.find('input').exists()).toBe(false)
  expect(dirtyAtNavigation).toEqual([false])
  expect(confirmState.show).toBe(false)
  expect(await decision).toBe(false)
})

it('после таймаута общий refresh освобождается, до срока сбой сети не завершает вход', async () => {
  request.mockResolvedValueOnce(reply(401)).mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(200, { token: token('a') }))
    .mockResolvedValueOnce(reply(200, {}))
  const first = apiRequest('/test')
  await settle(10000)
  expect((await first).status).toBe(401)
  expect(auth.token).toBe(token('a'))
  expect((await apiRequest('/test')).status).toBe(200)
})

it('старый refresh 401 не закрывает новый вход того же пользователя', async () => {
  let finish
  request.mockResolvedValueOnce(reply(401)).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const first = apiRequest('/test')
  await settle(0)
  announceLogin()
  auth.setTokens(token('b'))
  finish(reply(401))
  await first
  expect(auth.token).toBe(token('b'))
  expect(sessionBlocked()).toBe(false)
})
