import pdfWorkerPath from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url'
import { sanitizeHtml } from './sanitize'
import { SW_URL } from './webPushSubscription'

// Встроенные редакторы используют DOMParser и буфер обмена со строками.
// Пропускаем их через тот же очиститель, что и при обычном показе разметки.
// Исполняемый текст не принимаем. URL разрешены только для двух штатных воркеров.
if (globalThis.trustedTypes) {
  const allowedWorkers = new Set([pdfWorkerPath, SW_URL].map(path => new URL(path, location.origin).href))
  globalThis.trustedTypes.createPolicy('default', {
    createHTML: input => sanitizeHtml(input),
    createScriptURL(input, _type, sink) {
      const url = new URL(input, location.origin)
      if (url.origin !== location.origin || !allowedWorkers.has(url.href)
        || !['Worker constructor', 'ServiceWorkerContainer register'].includes(sink)) {
        throw new TypeError('Недопустимый источник фонового обработчика')
      }
      return url.href
    },
  })
}
