import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?worker&url', () => ({ default: '/assets/pdf.worker.mjs' }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

function usePolicies() {
  const policies = new Map()
  vi.stubGlobal('trustedTypes', {
    createPolicy(name, methods) {
      if (policies.has(name)) throw new Error('Повторная регистрация')
      policies.set(name, methods)
      return methods
    },
  })
  return policies
}

describe('Загрузка интерфейса и документов', () => {
  it('поддерживает обычную разметку редактора и оба штатных фоновых обработчика', async () => {
    const policies = usePolicies()
    await import('../browserPolicy')
    const policy = policies.get('default')
    expect(policy.createHTML('<p>Текст <strong>заявки</strong></p>')).toBe('<p>Текст <strong>заявки</strong></p>')
    expect(policy.createScript).toBeUndefined()
    expect(policy.createScriptURL('/sw.js', '', 'ServiceWorkerContainer register')).toBe(location.origin + '/sw.js')
    expect(policy.createScriptURL('/assets/pdf.worker.mjs', '', 'Worker constructor'))
      .toBe(location.origin + '/assets/pdf.worker.mjs')
    expect(() => policy.createScriptURL('/assets/other.js', '', 'Worker constructor')).toThrow(TypeError)
  })

  it.each([true, false])('читает текст Word и проверяет тип части документа, Trusted Types = %s', async supported => {
    if (supported) usePolicies()
    else vi.stubGlobal('trustedTypes', undefined)
    await import('../browserPolicy')
    const { parseWordXml, WORD_NS, UnsupportedDocumentError } = await import('../documentXml')
    const xml = `<w:document xmlns:w="${WORD_NS}"><w:body><w:t>Работы</w:t></w:body></w:document>`
    expect(parseWordXml(xml, 'document').documentElement.textContent).toBe('Работы')
    expect(() => parseWordXml(xml, 'numbering')).toThrow(UnsupportedDocumentError)
    expect(() => parseWordXml('<document />', 'document')).toThrow(UnsupportedDocumentError)
  })
})
