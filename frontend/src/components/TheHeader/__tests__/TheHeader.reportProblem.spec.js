import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { desktopViewport } from '@/__tests__/helpers/desktopViewport'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({}) }),
}))

const hasPermission = vi.fn()
vi.mock('@/stores/permissions', () => ({
  usePermissionsStore: () => ({ hasPermission, loaded: true, fetchPermissions: vi.fn(), mode: 'normal', effective: {}, denied: new Set() }),
}))

import TheHeader from '@/components/TheHeader/TheHeader.vue'

function mountHeader(props = {}) {
  return mount(TheHeader, {
    props,
    global: {
      mocks: {
        $bus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() },
        $router: { push: vi.fn(), replace: vi.fn().mockResolvedValue(undefined) },
        $route: { path: '/' },
      },
      stubs: { FeedbackModal: true, AnnouncementModal: true, UserNotifications: true, SkeletonLine: true },
    },
  })
}

it('показывает бейдж мобильного меню отдельно от колокольчика', async () => {
  global.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  setActivePinia(createPinia())
  const wrapper = mountHeader()
  try {
    const badge = () => wrapper.find('[data-testid="menu-unread-badge"]')
    expect(badge().exists()).toBe(false)
    await wrapper.setProps({ menuUnreadCount: 1 })
    expect(badge().text()).toBe('1')
    await wrapper.setProps({ menuUnreadCount: 14 })
    expect(badge().text()).toBe('14')
    await wrapper.setProps({ menuUnreadCount: 99 })
    expect(badge().text()).toBe('99')
    await wrapper.setProps({ menuUnreadCount: 100 })
    expect(badge().text()).toBe('99+')
    expect(wrapper.get('.header__burger').attributes('aria-description')).toBe('Непрочитанных: 100')
    expect(wrapper.find('.user__notifications .notifications__badge').exists()).toBe(false)
    await wrapper.setData({ unreadCount: 125 })
    expect(wrapper.get('.user__notifications .notifications__badge').text()).toBe('99+')
    expect(wrapper.get('.user__notifications').attributes('aria-description')).toBe('Непрочитанных: 125')
    await wrapper.setProps({ menuUnreadCount: 0 })
    expect(badge().exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})

describe('TheHeader — кнопка «Сообщить о проблеме» по праву', () => {
  let wrapper
  beforeEach(() => {
    desktopViewport()
    setActivePinia(createPinia())
    hasPermission.mockReset()
    global.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  })
  afterEach(() => {
    wrapper?.unmount()
    vi.unstubAllGlobals()
  })

  const feedbackBtn = (w) => w.find('[data-testid="header-button-feedback"]')

  it('скрыта без права header.report_problem', async () => {
    hasPermission.mockReturnValue(false)
    wrapper = mountHeader()
    await flushPromises()
    expect(feedbackBtn(wrapper).exists()).toBe(false)
  })

  it('видна при наличии права', async () => {
    hasPermission.mockImplementation((key) => key === 'header.report_problem')
    wrapper = mountHeader()
    await flushPromises()
    expect(feedbackBtn(wrapper).exists()).toBe(true)
  })
})

describe('TheHeader — кнопка «Подать заявку» по праву page.new_application', () => {
  let wrapper
  beforeEach(() => {
    setActivePinia(createPinia())
    hasPermission.mockReset()
    global.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  })
  afterEach(() => wrapper?.unmount())

  const submitBtn = (w) => w.find('[data-testid="header-button-submit-app"]')

  it('скрыта без права page.new_application', async () => {
    hasPermission.mockReturnValue(false)
    wrapper = mountHeader()
    await flushPromises()
    expect(submitBtn(wrapper).exists()).toBe(false)
  })

  it('видна при наличии page.new_application', async () => {
    hasPermission.mockImplementation((key) => key === 'page.new_application')
    wrapper = mountHeader()
    await flushPromises()
    expect(submitBtn(wrapper).exists()).toBe(true)
  })

  it('старое право кнопки не заменяет право на форму', async () => {
    hasPermission.mockImplementation((key) => key === 'header.create_application')
    wrapper = mountHeader()
    await flushPromises()
    expect(submitBtn(wrapper).exists()).toBe(false)
  })
})
