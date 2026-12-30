import { afterEach, describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import BaseDropdown from '../BaseDropdown.vue';
import ApplicationsFilterModal from '../../ApplicationsFilterModal.vue';

const options = [{ id: 1, name: 'Ввоз' }, { id: 2, name: 'Вывоз' }];
let wrapper;
afterEach(() => wrapper?.unmount());

describe('BaseDropdown — тумблеры справа от пунктов', () => {
  it('показывает заданную подпись только при непустом множественном выборе', async () => {
    wrapper = mount(BaseDropdown, {
      props: {
        multiple: true, options, modelValue: [], placeholder: 'Тип вложения',
        summaryLabel: 'Вложения', selectionText: 'Ввоз и вывоз',
      },
    });
    const text = () => wrapper.get('.base-dropdown__text').text();
    expect(text()).toBe('Тип вложения');
    await wrapper.setProps({ modelValue: [1, 2] });
    expect(text()).toBe('Ввоз и вывоз');
    await wrapper.setProps({ selectionText: '' });
    expect(text()).toBe('Вложения: 2');
    await wrapper.setProps({ multiple: false, modelValue: 1, selectionText: 'Ввоз и вывоз' });
    expect(text()).toBe('Ввоз');
  });

  it('сохраняет обычный мультивыбор и не показывает тумблеры при одиночном выборе', async () => {
    wrapper = mount(BaseDropdown, { props: { multiple: true, options, modelValue: [1] } });
    await wrapper.get('.base-dropdown__button').trigger('click');
    expect(wrapper.findAll('.base-dropdown__check')).toHaveLength(2);
    expect(wrapper.find('.base-dropdown__switch').exists()).toBe(false);
    await wrapper.setProps({ multiple: false, switchOptions: true, modelValue: 1 });
    expect(wrapper.findAll('[role="option"]')).toHaveLength(2);
    expect(wrapper.find('.base-dropdown__check, .base-dropdown__switch').exists()).toBe(false);
  });

  it('нажатие на тумблер меняет выбор один раз и оставляет список открытым', async () => {
    wrapper = mount(BaseDropdown, {
      props: { multiple: true, switchOptions: true, options, modelValue: [1] },
    });
    expect(wrapper.get('.base-dropdown__text').text()).toBe('Ввоз');
    await wrapper.get('.base-dropdown__button').trigger('click');
    expect(wrapper.get('[role="listbox"]').attributes('aria-multiselectable')).toBe('true');
    expect(wrapper.find('.base-dropdown__check').exists()).toBe(false);
    const rows = wrapper.findAll('[role="option"]');
    for (const row of rows) {
      expect(row.element.tagName).toBe('BUTTON');
      expect(row.get('.base-dropdown__switch').attributes('aria-hidden')).toBe('true');
      expect(row.find('button, input, [role="switch"], [tabindex]').exists()).toBe(false);
    }
    expect(rows[1].attributes('aria-selected')).toBe('false');
    await rows[1].get('.base-dropdown__switch').trigger('click');
    expect(wrapper.emitted('update:modelValue')).toEqual([[[1, 2]]]);
    await wrapper.setProps({ modelValue: [1, 2] });
    expect(rows[1].attributes('aria-selected')).toBe('true');
    await rows[0].trigger('click');
    expect(wrapper.emitted('update:modelValue')[1]).toEqual([[2]]);
    expect(wrapper.get('.base-dropdown__button').attributes('aria-expanded')).toBe('true');
  });

  it('в мобильном Центре использует тот же выбор для справочников и типов вложений', async () => {
    wrapper = mount(ApplicationsFilterModal, {
      attachTo: document.body,
      props: {
        show: true,
        directoryFilters: [{
          field: 'organizations', values: [], options: [{ id: 7, name: 'Организация' }],
          summaryLabel: 'Организация', allLabel: 'Все организации',
        }],
        stateFilters: [{
          field: 'types', values: [1], allLabel: 'Тип вложения', summaryLabel: 'Вложения',
          selectionText: 'Только ввоз',
          options: options.map(({ id, name }) => ({ value: id, label: name })),
        }],
      },
      global: { stubs: { BaseModal: { template: '<div><slot /></div>' }, DateFilter: true } },
    });
    const filters = wrapper.findAllComponents(BaseDropdown);
    expect(filters.map(f => f.props('switchOptions'))).toEqual([true, true]);
    const trigger = filters[1].get('.base-dropdown__button');
    expect(trigger.text()).toBe('Только ввоз');
    trigger.element.focus();
    await trigger.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    const rows = document.querySelectorAll('[role="option"]');
    expect(document.activeElement).toBe(rows[0]);
    rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(rows[1]);
    rows[1].click();
    expect(wrapper.emitted('set-filter')).toEqual([['types', [1, 2]]]);
    expect(document.activeElement).toBe(rows[1]);
    rows[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(document.activeElement).toBe(trigger.element);
    expect(trigger.attributes('aria-expanded')).toBe('false');
  });
});
