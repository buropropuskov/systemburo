import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { resetOnboardingForUser } from '@/api/onboarding'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { resetUserTour } from '@/components/admin/resetUserTour'
import { adminOnboardingSteps } from '@/components/onboarding/adminOnboardingSteps'
import { useDeletionsStore } from '@/stores/deletions'

vi.mock('@/api/onboarding', () => ({ resetOnboardingForUser: vi.fn().mockResolvedValue('ok') }))
vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }))

describe('Сброс обучения в карточке сотрудника', () => {
  let dialog
  const user = { username: 'demo' }
  const button = id => document.querySelector(`[data-testid="confirm-${id}"]`)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    setActivePinia(createPinia())
    dialog = mount(ConfirmDialog)
  })

  afterEach(() => {
    dialog.unmount()
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it.each([
    [
      'admin',
      'Снять отметку о прохождении курса «Администратор» у сотрудника «demo»? Доступные курсы можно открыть в меню «Обучение».',
      'Снять отметку',
      'У сотрудника demo снята отметка о прохождении курса «Администратор».',
    ],
    [
      '',
      'Снять отметки о прохождении всех курсов у сотрудника «demo»? Доступные курсы можно открыть в меню «Обучение».',
      'Снять отметки',
      'У сотрудника demo сняты отметки о прохождении всех курсов.',
    ],
  ])('подтверждает выбранный объём и сообщает результат без обещания автопоказа (%s)', async (key, question, action, result) => {
    const pending = resetUserTour(user, key)
    await nextTick()
    expect(document.querySelector('.confirm-dialog__title').textContent.trim()).toBe('Сброс обучения')
    expect(document.querySelector('.confirm-dialog__body').textContent.trim()).toBe(question)
    expect(button('ok').textContent.trim()).toBe(action)
    expect(resetOnboardingForUser).not.toHaveBeenCalled()
    button('ok').click()
    await pending
    expect(resetOnboardingForUser).toHaveBeenCalledExactlyOnceWith('demo', key || undefined)
    const [notice] = useDeletionsStore().items
    expect(notice.type).toBe('success')
    expect(notice.prefix + notice.bold + notice.suffix).toBe(result)
  })

  it('при отмене не отправляет запрос и не показывает уведомление', async () => {
    const pending = resetUserTour(user, 'admin')
    await nextTick()
    button('cancel').click()
    await pending
    expect(resetOnboardingForUser).not.toHaveBeenCalled()
    expect(useDeletionsStore().items).toHaveLength(0)
  })

  it('при отказе сервера не сообщает о снятии отметок', async () => {
    resetOnboardingForUser.mockRejectedValueOnce(new Error('Недостаточно прав'))
    const pending = resetUserTour(user, '')
    await nextTick()
    button('ok').click()
    await pending
    expect(resetOnboardingForUser).toHaveBeenCalledExactlyOnceWith('demo', undefined)
    expect(useDeletionsStore().items).toEqual([
      expect.objectContaining({ type: 'error', bold: 'Недостаточно прав' }),
    ])
  })

  it('объясняет администратору ручной запуск доступных курсов', () => {
    const step = adminOnboardingSteps.find(item => item.id === 'admin-users-reset-onboarding')
    expect(step.description).toContain('Доступные курсы можно открыть в меню «Обучение»')
    expect(step.description).not.toContain('при следующем входе')
  })
})
