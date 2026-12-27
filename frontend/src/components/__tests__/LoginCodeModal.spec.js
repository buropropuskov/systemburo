import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import LoginCodeModal from '@/components/LoginCodeModal.vue'

const challenge = {
  challenge_id: '00000000-0000-4000-8000-000000000001',
  masked_email: 't•••@example.test',
  expires_in: 300,
  resend_after: 60,
  state: 'sent',
}

const page = new DOMWrapper(document.body)
let wrapper

async function paste(value) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => value } })
  page.get('.digits').element.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  await nextTick()
}

describe('Окно «Код из письма»', () => {
  beforeEach(() => {
    // Учитываем интервалы формы отдельно от отложенных событий DOM.
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'))
    wrapper = mount(LoginCodeModal, { props: { challenge } })
  })
  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('показывает помощь и закрывается только после полного клика по затемнению или крестику', async () => {
    expect(page.get('.base-modal-overlay').attributes('data-theme')).toBe('light')
    expect(page.get('[role="dialog"]').attributes('aria-label')).toBe('Код из письма')
    const help = page.get('[aria-controls="mail-help"]')
    await help.trigger('click')
    expect(help.attributes('aria-expanded')).toBe('true')
    expect(page.get('#mail-help').text()).toContain('Проверьте папку «Спам»')
    await help.trigger('click')
    expect(help.attributes('aria-expanded')).toBe('false')

    const overlay = page.get('.base-modal-overlay')
    await page.get('.digits').trigger('mousedown')
    await overlay.trigger('mouseup')
    expect(wrapper.emitted('close')).toBeUndefined()
    await overlay.trigger('mousedown')
    await overlay.trigger('mouseup')
    expect(wrapper.emitted('close')).toHaveLength(1)
    await page.get('[data-testid="modal-button-close"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(2)
  })

  it('принимает только шесть цифр с нулём в начале и заменяет выделенное при вставке', async () => {
    const field = page.get('.digits')
    await field.setValue('01x 45')
    expect(field.element.value).toBe('0145')
    await page.get('.confirm').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(page.get('#mail-status').text()).toBe('Введите все 6 цифр.')
    expect(document.activeElement).toBe(field.element)
    field.element.setSelectionRange(1, 2)
    await paste('1-2 3')
    expect(field.element.value).toBe('012345')
    expect(field.element.selectionStart).toBe(4)
    expect(field.attributes('aria-invalid')).toBe('false')
    await paste('00 01 26')
    expect(field.element.value).toBe('000126')
    await page.get('.confirm').trigger('submit')
    expect(wrapper.emitted('submit')).toEqual([[{ code: '000126' }]])
    await wrapper.setProps({ waiting: true })
    await page.get('.confirm').trigger('submit')
    expect(page.get('.confirm-btn').element.disabled).toBe(true)
    expect(wrapper.emitted('submit')).toHaveLength(1)
  })

  it('открывает повтор ровно на границе и заново учитывает серверный cooldown', async () => {
    expect(page.get('[role="timer"]').text()).toBe('Повтор через 1:00')
    await vi.advanceTimersByTimeAsync(59999)
    expect(page.get('[role="timer"]').text()).toBe('Повтор через 0:01')
    expect(page.get('.opts').text()).not.toContain('Отправить ещё раз')
    await vi.advanceTimersByTimeAsync(1)
    await page.get('.opts button').trigger('click')
    expect(wrapper.emitted('submit')).toEqual([[{ resend_code: true }]])
    await wrapper.setProps({
      challenge: { ...challenge, state: 'cooldown', resend_after: 4, expires_in: 21 },
    })
    expect(page.get('[role="timer"]').text()).toBe('Повтор через 0:04')
    expect(page.get('.digits').element.disabled).toBe(false)
    expect(page.get('#mail-status').text()).toContain('последнего письма')
    await vi.advanceTimersByTimeAsync(4000)
    expect(page.get('.opts').text()).toContain('Отправить ещё раз')
  })

  it.each(['locked', 'expired'])('после %s принимает только запрос нового кода по истечении паузы', async state => {
    await page.get('.digits').setValue('015672')
    await wrapper.setProps({ challenge: { ...challenge, state, resend_after: 2 } })
    expect(page.get('.digits').element.disabled).toBe(true)
    expect(page.get('.digits').element.value).toBe('')
    expect(page.get('.confirm-btn').text()).toBe('Получить новый код')
    expect(page.get('.confirm-btn').element.disabled).toBe(true)
    await page.get('.confirm').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(2000)
    expect(page.get('.confirm-btn').element.disabled).toBe(false)
    await page.get('.confirm').trigger('submit')
    expect(wrapper.emitted('submit')).toEqual([[{ resend_code: true }]])
  })

  it('при истечении срока в спящей вкладке не отправляет ни код, ни новое письмо', async () => {
    await page.get('.digits').setValue('019921')
    vi.setSystemTime(Date.now() + challenge.expires_in * 1000)
    await page.get('.confirm').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(page.get('#mail-status').text()).toBe('Срок действия кода истёк.')
    expect(page.get('.digits').element.value).toBe('')
    expect(page.get('.confirm-btn').text()).toBe('Получить новый код')
  })

  it('ограничение отправки не продлевает срок уже выданного кода', async () => {
    await wrapper.setProps({ challenge: { ...challenge, expires_in: 3, resend_after: 0 } })
    await vi.advanceTimersByTimeAsync(2000)
    await wrapper.setProps({ sendRetryUntil: Date.now() + 4000 })
    expect(page.get('.digits').element.disabled).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(page.get('.digits').element.disabled).toBe(true)
    expect(page.get('.confirm-btn').text()).toBe('Получить новый код')
    expect(page.get('.confirm-btn').element.disabled).toBe(true)
    expect(page.get('[role="timer"]').text()).toContain('0:03')
    await vi.advanceTimersByTimeAsync(3000)
    expect(page.get('.confirm-btn').element.disabled).toBe(false)
  })

  it('возобновляет отсчёт для повтора после истечения кода', async () => {
    await wrapper.setProps({ challenge: { ...challenge, state: 'expired', expires_in: 0, resend_after: 0 } })
    expect(vi.getTimerCount()).toBe(0)
    await wrapper.setProps({ sendRetryUntil: Date.now() + 2000 })
    expect(vi.getTimerCount()).toBe(1)
    expect(page.get('.confirm-btn').element.disabled).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(vi.getTimerCount()).toBe(0)
    await page.get('.confirm').trigger('submit')
    expect(wrapper.emitted('submit')).toEqual([[{ resend_code: true }]])
  })

  it('убирает таймер, введённый код и помощь при закрытии', async () => {
    await page.get('.digits').setValue('011011')
    await page.get('[aria-controls="mail-help"]').trigger('click')
    expect(vi.getTimerCount()).toBe(1)
    await wrapper.setProps({ challenge: null })
    expect(vi.getTimerCount()).toBe(0)
    expect(page.find('.mail-window').exists()).toBe(false)
    await wrapper.setProps({ challenge })
    expect(page.get('.digits').element.value).toBe('')
    expect(page.get('[aria-controls="mail-help"]').attributes('aria-expanded')).toBe('false')
  })
})
