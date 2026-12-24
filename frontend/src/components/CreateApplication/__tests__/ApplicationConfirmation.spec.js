import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import ApplicationConfirmation from '../ApplicationConfirmation.vue';
import ApplicationDataNotice from '../ApplicationDataNotice.vue';
import { getConsentGate } from '@/api/pdConsent';

vi.mock('@/api/pdConsent', () => ({ getConsentGate: vi.fn() }));

const props = { label: 'Подтверждение', testId: 'confirmation' };
const revision = { version: 4, hash: 'current', text: '<p>Актуальный текст</p>' };
const policy = { publication_id: 17, version: 3, hash: 'policy', text: '<p>Правила обработки</p>' };

function mockScreen(matches) {
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    matches,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
}

describe('ApplicationConfirmation', () => {
  beforeEach(() => getConsentGate.mockReset());
  afterEach(() => vi.unstubAllGlobals());

  it('открывает на широком экране конкретную редакцию в отдельной вкладке', async () => {
    mockScreen(false);
    getConsentGate.mockResolvedValue(revision);
    const wrapper = mount(ApplicationConfirmation, { props });
    await flushPromises();
    const link = wrapper.get('a');
    expect(link.text()).toBe('Обработка персональных данных · редакция № 4');
    expect(link.attributes('href')).toBe('/data-processing#revision=4&hash=current');
    expect(link.attributes('target')).toBe('_blank');
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    wrapper.unmount();
  });

  it('без политики идентификатор личного согласия не попадает в подтверждение', async () => {
    mockScreen(false);
    getConsentGate.mockResolvedValue({ ...revision, publication_id: 42 });
    const wrapper = mount(ApplicationConfirmation, { props });
    await flushPromises();
    expect(wrapper.get('a').attributes('href')).toBe('/data-processing#revision=4&hash=current');
    await wrapper.get('input').setValue(true);
    expect(wrapper.emitted('update:modelValue')).toEqual([[{ version: 4, hash: 'current' }]]);
    wrapper.unmount();
  });

  it('обе отметки открывают одну публикацию, повторная публикация сбрасывает подтверждение', async () => {
    mockScreen(false);
    getConsentGate.mockResolvedValue({ ...revision, policy });
    const form = mount(ApplicationConfirmation, {
      props: { ...props, modelValue: { version: 3, hash: 'policy', publication_id: 16 } },
    });
    const employee = mount(ApplicationDataNotice, { props: { ...props, loadCurrent: true } });
    await flushPromises();
    for (const wrapper of [form, employee]) {
      expect(wrapper.get('a').attributes('href')).toBe('/data-processing?document=policy#revision=3&hash=policy&publication_id=17');
      expect(wrapper.get('a').text()).toContain('Политика обработки персональных данных');
    }
    expect(form.emitted('update:modelValue')).toEqual([[null]]);
    await form.setProps({ modelValue: null });
    await form.get('input').setValue(true);
    expect(form.emitted('update:modelValue').at(-1)).toEqual([{ publication_id: 17, version: 3, hash: 'policy' }]);
    form.unmount();
    employee.unmount();
  });

  it('на телефоне из карточки сотрудника открывается только текст политики', async () => {
    mockScreen(true);
    getConsentGate.mockResolvedValue({ ...revision, policy });
    const wrapper = mount(ApplicationDataNotice, { props: { ...props, loadCurrent: true } });
    try {
      await flushPromises();
      await wrapper.get('.document-trigger').trigger('click');
      await flushPromises();
      expect(document.body.textContent).toContain('Правила обработки');
      expect(document.body.textContent).not.toContain('Актуальный текст');
    } finally {
      wrapper.unmount();
    }
  });

  it('на телефоне Escape закрывает документ, сохраняя форму дополнения', async () => {
    mockScreen(true);
    getConsentGate.mockResolvedValue(revision);
    const closeForm = vi.fn();
    const wrapper = mount({
      render: () => h(BaseModal, {
        show: true, zIndex: 10010, title: 'Дополнение', onClose: closeForm,
      }, () => h(ApplicationConfirmation, { ...props, modalZIndex: 10012 })),
    }, { attachTo: document.body });
    try {
      await flushPromises();
      const trigger = [...document.querySelectorAll('button')]
        .find(button => button.textContent.includes('Обработка персональных данных · редакция № 4'));
      expect(trigger).toBeDefined();
      trigger.click();
      await flushPromises();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(document.body.textContent).toContain('Актуальный текст');

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flushPromises();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(closeForm).not.toHaveBeenCalled();
    } finally {
      wrapper.unmount();
    }
  });

  it('передаёт редакцию показанного текста и сбрасывает прежнюю отметку', async () => {
    getConsentGate.mockResolvedValue({ version: 4, hash: 'new', text: '<p>Актуальный текст</p>' });
    const wrapper = mount(ApplicationConfirmation, {
      props: { ...props, modelValue: { version: 4, hash: 'old' } },
      global: { stubs: { BaseModal: true } },
    });
    await flushPromises();
    expect(wrapper.emitted('update:modelValue')).toEqual([[null]]);
    await wrapper.setProps({ modelValue: null });
    await wrapper.get('[data-testid="confirmation"]').setValue(true);
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([{ version: 4, hash: 'new' }]);
  });

  it('позволяет повторить загрузку после ошибки', async () => {
    getConsentGate.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ version: 4, hash: 'new', text: '<p>Актуальный текст</p>' });
    const wrapper = mount(ApplicationConfirmation, {
      props,
      global: { stubs: { BaseModal: true } },
    });
    await flushPromises();
    expect(wrapper.find('[data-testid="confirmation"]').exists()).toBe(false);
    await wrapper.get('button').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="confirmation"]').exists()).toBe(true);
  });
});
