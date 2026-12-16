import { threadId } from 'node:worker_threads'

// В Node одноимённые каналы общие для всех потоков, даже при разных окнах jsdom.
// Сохраняем обмен между вкладками одного теста и разделяем независимые сеансы.
const Channel = globalThis.window?.BroadcastChannel
if (typeof Channel === 'function') {
  window.BroadcastChannel = class extends Channel {
    constructor(name) {
      super(name === 'buro.session.event' ? name + ':' + threadId : name)
    }
  }
}
