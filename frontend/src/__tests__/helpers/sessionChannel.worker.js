import { parentPort } from 'node:worker_threads'

// Второй поток использует ту же настройку, что и окружение jsdom в Vitest.
globalThis.window = globalThis
await import('./sessionChannel.js')
const channel = new window.BroadcastChannel('buro.session.event')
parentPort.postMessage(channel.name)
channel.close()
