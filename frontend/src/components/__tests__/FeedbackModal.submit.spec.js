import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { apiRequest } from '@/api/client'
import FeedbackModal from '@/components/FeedbackModal.vue'

const { notify } = vi.hoisted(() => ({ notify: vi.fn() }))

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 'test-token' }) }))
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }))

const message = 'Не открывается форма заявки.'

describe('FeedbackModal — отправка обращения', () => {
  let wrapper

  beforeEach(async () => {
    vi.resetAllMocks()
    wrapper = mount(FeedbackModal, {
      props: { show: false, autoFocus: false },
      global: { stubs: { teleport: true } }
    })
    await wrapper.setProps({ show: true })
    await flushPromises()
    await wrapper.get('textarea').setValue(message)
  })

  afterEach(() => wrapper?.unmount())

  it('закрывается по ответу сервера, пока уведомление ещё показано', async () => {
    let resolveRequest
    apiRequest.mockReturnValue(new Promise(resolve => { resolveRequest = resolve }))
    notify.mockReturnValue('active-notification')

    await wrapper.get('.modal-btn--submit').trigger('click')
    expect(wrapper.get('.submit-spinner').exists()).toBe(true)
    expect(wrapper.get('.modal__close').element.disabled).toBe(true)
    await wrapper.vm.submitFeedback()
    expect(apiRequest).toHaveBeenCalledTimes(1)

    resolveRequest({ ok: true, json: async () => ({ id: 16 }) })
    await flushPromises()

    expect(wrapper.vm.isSubmitting).toBe(false)
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(wrapper.vm.message).toBe('')
    expect(wrapper.emitted('submitted')).toEqual([[message]])
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'success', bold: '#16' }))
  })

  it('сохраняет сообщение и разрешает повторить отправку после ошибки', async () => {
    apiRequest.mockResolvedValue({ ok: false, json: async () => ({ message: 'Попробуйте ещё раз' }) })

    await wrapper.get('.modal-btn--submit').trigger('click')
    await flushPromises()

    expect(wrapper.get('textarea').element.value).toBe(message)
    expect(wrapper.get('.modal-btn--submit').element.disabled).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('Попробуйте ещё раз')
    expect(wrapper.emitted('submitted')).toBeUndefined()

    apiRequest.mockResolvedValue({ ok: true, json: async () => ({ id: 17 }) })
    await wrapper.get('.modal-btn--submit').trigger('click')
    await flushPromises()

    expect(apiRequest).toHaveBeenCalledTimes(2)
    expect(wrapper.emitted('submitted')).toEqual([[message]])
  })
})
