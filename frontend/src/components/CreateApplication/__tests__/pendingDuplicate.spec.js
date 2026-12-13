import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { useAuthStore } from '@/stores/auth'
import {
  clearPendingDuplicate, putPendingDuplicate, takePendingDuplicate, useDuplicateSource,
} from '../pendingDuplicate'

function login(id, sid = 'first', revision = 1) {
  const claims = { user_id: id, sid, revision, exp: Math.floor(Date.now() / 1000) + 3600 }
  useAuthStore().setTokens(`e30.${btoa(JSON.stringify(claims))}.fixture`)
}

function prepareNavigation() {
  let afterEach, onError
  const stop = vi.fn()
  const router = {
    afterEach(handler) { afterEach = handler; return stop },
    onError(handler) { onError = handler; return stop },
  }
  const host = mount(defineComponent({
    setup() {
      const { beginDuplicate } = useDuplicateSource({ currentUserId: 1, mode: 'user', application: { id: 8 } })
      const first = beginDuplicate()
      const current = beginDuplicate()
      expect(first.commit({ message: 'старый' }, router)).toBe(false)
      expect(current.commit({ message: 'новый' }, router)).toBe(true)
      return () => h('div')
    },
  }))
  host.unmount()
  return { afterEach, onError, stop }
}

describe('Передача дубликата заявки', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    login(1)
  })

  it('передаёт отдельный снимок один раз, не записывая его в хранилища браузера', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    try {
      const draft = { attachments: [{ id: 10 }] }
      expect(putPendingDuplicate(draft)).toBe(true)
      draft.attachments[0].id = 20
      login(1, 'first', 2)
      expect(takePendingDuplicate()).toEqual({ ownerId: 1, attachments: [{ id: 10 }] })
      expect(takePendingDuplicate()).toBeNull()
      expect(setItem).not.toHaveBeenCalled()
    } finally { setItem.mockRestore() }
  })

  it('не принимает запись с чужим или неизвестным владельцем', () => {
    expect(putPendingDuplicate({ ownerId: 2 })).toBe(false)
    useAuthStore().clearTokens()
    expect(putPendingDuplicate({ message: 'пусто' })).toBe(false)
    expect(takePendingDuplicate()).toBeNull()
  })

  it.each(['отмена', 'выход', 'другой пользователь', 'новая сессия'])('очищает дубликат · %s', reason => {
    putPendingDuplicate({ message: 'данные' })
    if (reason === 'отмена') clearPendingDuplicate()
    if (reason === 'выход') useAuthStore().clearTokens()
    if (reason === 'другой пользователь') login(2)
    if (reason === 'новая сессия') login(1, 'second')
    login(1)
    expect(takePendingDuplicate()).toBeNull()
  })

  it('сохраняет дубликат при переходе из карточки в форму и освобождает обработчики', () => {
    const { afterEach, stop } = prepareNavigation()
    afterEach({ name: 'NewApplication' })
    expect(takePendingDuplicate()).toEqual({ ownerId: 1, message: 'новый' })
    expect(stop).toHaveBeenCalledTimes(2)
  })

  it.each(['отмена', 'другая страница', 'ошибка'])('очищает буфер при срыве перехода · %s', reason => {
    const { afterEach, onError, stop } = prepareNavigation()
    if (reason === 'отмена') afterEach({ name: 'NewApplication' }, {}, new Error('cancelled'))
    if (reason === 'другая страница') afterEach({ name: 'Forbidden' })
    if (reason === 'ошибка') onError(new Error('failed'))
    expect(stop).toHaveBeenCalledTimes(2)
    expect(takePendingDuplicate()).toBeNull()
  })
})
