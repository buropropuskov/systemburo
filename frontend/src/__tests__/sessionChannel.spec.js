import { once } from 'node:events'
import { resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { expect, it } from 'vitest'
import { observeSession, sessionBlocked } from '../utils/sessionSync'

const key = 'buro.session.event'

it('разделяет каналы сеанса независимых потоков и не меняет другие каналы', async () => {
  const local = new window.BroadcastChannel(key)
  const other = new window.BroadcastChannel('other')
  const worker = new Worker(resolve('src/__tests__/helpers/sessionChannel.worker.js'))
  try {
    const [remoteName] = await once(worker, 'message')
    expect(local.name).not.toBe(key)
    expect(local.name).not.toBe(remoteName)
    expect(other.name).toBe('other')
  } finally {
    local.close()
    other.close()
    await worker.terminate()
  }
})

it('сохраняет доставку события выхода из второй вкладки одного теста', async () => {
  const tab = new window.BroadcastChannel(key)
  const { promise, resolve } = Promise.withResolvers()
  const stop = observeSession(resolve)
  try {
    expect(sessionBlocked()).toBe(false)
    tab.postMessage('out:11111111-2222-4333-8444-555555555555')
    await promise
    expect(sessionBlocked()).toBe(true)
  } finally {
    stop()
    tab.close()
    sessionStorage.clear()
  }
})
