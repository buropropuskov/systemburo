// При открытии потока resync уже запрашивает актуальные данные. Ждём его
// только при первом подключении. Поздние события всегда требуют свежего чтения.
export function initialStreamLoad(stream, load, onStatus) {
  let waiting = true
  let closed = false
  let timer
  let unsubscribe
  let status

  function stopWaiting() {
    if (!waiting) return
    waiting = false
    clearTimeout(timer)
    if (!onStatus) unsubscribe?.()
  }

  function cancel() {
    if (closed) return
    closed = true
    stopWaiting()
    if (onStatus) unsubscribe?.()
  }

  function trigger() {
    if (closed) return
    stopWaiting()
    return load()
  }

  function start() {
    if (waiting) return trigger()
  }

  // onStatus синхронно отдаёт текущее состояние. После ошибки подключения
  // ждать resync незачем. При connected его вызовет сам поток.
  unsubscribe = stream.onStatus?.(next => {
    if (closed) return
    status = next
    onStatus?.(next)
    if (timer !== undefined && (next === 'reconnecting' || next === 'fallback')) {
      return start()
    }
  })
  if (status === 'disconnected') timer = setTimeout(start, 300)
  else Promise.resolve().then(start)

  return { trigger, stopWaiting, cancel }
}
