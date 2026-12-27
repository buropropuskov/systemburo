import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initialStreamLoad } from '../initialStreamLoad'

function open(status, observer) {
  const off = vi.fn()
  let send
  const stream = {
    onStatus(fn) {
      send = fn
      fn(status)
      return off
    },
  }
  const result = Promise.resolve('ready')
  const load = vi.fn(() => result)
  const controls = initialStreamLoad(stream, load, observer)
  return { ...controls, send, off, load, result }
}

describe('Первое чтение при подключении потока', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('первый сигнал заменяет таймер, следующий возвращает новый результат', async () => {
    const s = open('disconnected')
    await vi.advanceTimersByTimeAsync(299)
    expect(s.load).not.toHaveBeenCalled()
    s.send('connected')
    expect(s.trigger()).toBe(s.result)
    await vi.advanceTimersByTimeAsync(1)
    expect(s.load).toHaveBeenCalledTimes(1)
    expect(s.off).toHaveBeenCalledTimes(1)
    s.trigger()
    expect(s.load).toHaveBeenCalledTimes(2)
    s.cancel()
    expect(s.off).toHaveBeenCalledTimes(1)
  })

  it('продолжает сообщать о состоянии канала до ухода с экрана', async () => {
    const observe = vi.fn()
    const s = open('disconnected', observe)
    s.send('reconnecting')
    expect(s.load).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(300)
    s.send('connected')
    s.trigger()
    expect(s.load).toHaveBeenCalledTimes(2)
    expect(observe.mock.calls.flat()).toEqual(['disconnected', 'reconnecting', 'connected'])
    expect(s.off).not.toHaveBeenCalled()
    s.cancel()
    s.cancel()
    s.send('fallback')
    s.trigger()
    expect(observe).toHaveBeenCalledTimes(3)
    expect(s.off).toHaveBeenCalledTimes(1)
    expect(s.load).toHaveBeenCalledTimes(2)
  })

  it.each(['connected', 'fallback', 'reconnecting'])('при %s начинает без таймера', async status => {
    const s = open(status)
    await Promise.resolve()
    expect(s.load).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    s.trigger()
    expect(s.load).toHaveBeenCalledTimes(2)
  })

  it('если поток задержался, загружает по таймеру и сверяет при подключении', async () => {
    const s = open('disconnected')
    await vi.advanceTimersByTimeAsync(300)
    expect(s.load).toHaveBeenCalledTimes(1)
    s.trigger()
    expect(s.load).toHaveBeenCalledTimes(2)
  })

  it.each(['disconnected', 'connected'])('уход при %s отменяет ожидающий запуск', async status => {
    const s = open(status)
    s.cancel()
    await vi.advanceTimersByTimeAsync(300)
    expect(s.load).not.toHaveBeenCalled()
    expect(s.off).toHaveBeenCalledTimes(1)
  })
})
