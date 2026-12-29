import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeLegacyUserDraft } from '../removeLegacyUserDraft'

const draft = 'draftApplicationState'
const duplicate = 'pendingDuplicateState'
const preserved = ['theme', 'application-command:pending', 'draftApplicationState:other']

function prepare() {
  for (const storage of [localStorage, sessionStorage]) {
    for (const key of [draft, duplicate, ...preserved]) storage.setItem(key, 'test')
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const storage of [localStorage, sessionStorage]) {
    for (const key of [draft, duplicate, ...preserved]) storage.removeItem(key)
  }
})

describe('Устаревшие локальные данные заявки при запуске', () => {
  it('удаляет обе записи без чтения, не затрагивая вкладку, настройки и повтор подачи', () => {
    prepare()
    const read = vi.spyOn(Storage.prototype, 'getItem')
    const remove = vi.spyOn(Storage.prototype, 'removeItem')
    removeLegacyUserDraft()
    removeLegacyUserDraft()
    expect(read).not.toHaveBeenCalled()
    expect(new Set(remove.mock.calls.map(([key]) => key))).toEqual(new Set(['newUserDraft', draft, duplicate]))
    expect(localStorage.getItem(draft)).toBeNull()
    expect(localStorage.getItem(duplicate)).toBeNull()
    for (const key of preserved) expect(localStorage.getItem(key)).toBe('test')
    for (const key of [draft, duplicate, ...preserved]) expect(sessionStorage.getItem(key)).toBe('test')
  })

  it.each([[draft, duplicate], [duplicate, draft]])('после отказа удалить %s очищает другую запись и допускает повтор', (blocked, other) => {
    prepare()
    const remove = Storage.prototype.removeItem
    const mock = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (key) {
      if (key === blocked) throw new DOMException('Недоступно', 'SecurityError')
      remove.call(this, key)
    })
    expect(removeLegacyUserDraft).not.toThrow()
    expect(localStorage.getItem(other)).toBeNull()
    expect(localStorage.getItem(blocked)).toBe('test')
    mock.mockRestore()
    removeLegacyUserDraft()
    expect(localStorage.getItem(blocked)).toBeNull()
  })
})
