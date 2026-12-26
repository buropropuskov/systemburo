import { afterEach, describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import SessionExpiredModal from '../SessionExpiredModal.vue';
import BaseModal from '../ui/BaseModal.vue';

let wrapper;
function open(mode) {
  wrapper = mount(SessionExpiredModal, {
    props: { mode, timeRemaining: 150, maxTime: 300 },
    attachTo: document.body,
  });
  return document.querySelector('[data-testid="session-expired-modal"]');
}

afterEach(() => {
  wrapper?.unmount();
});

describe('Предупреждения о завершении сеанса', () => {
  it('подтверждает присутствие без продления сеанса', async () => {
    const dialog = open('idle');
    expect(dialog.getAttribute('aria-label')).toBe('Вы ещё здесь?');
    expect(dialog.querySelector('[role="timer"]').textContent).toBe('02:30');
    expect(dialog.querySelector('circle[stroke-dasharray]').getAttribute('stroke-dasharray')).toBe('50 100');
    await wrapper.setProps({ timeRemaining: 9 });
    expect(dialog.querySelector('[role="timer"]').textContent).toBe('00:09');
    const button = dialog.querySelector('.lk-button--primary');
    expect(button.textContent.trim()).toBe('Да, я здесь');
    button.click();
    expect(wrapper.emitted('confirm-presence')).toHaveLength(1);
    expect(wrapper.emitted('extend-session')).toBeUndefined();
  });

  it('при смене режима заменяет заголовок, таймер и действие', async () => {
    const dialog = open('idle');
    await wrapper.setProps({ mode: 'renew', timeRemaining: 600, maxTime: 600 });
    expect(dialog.querySelector('h3').textContent.trim()).toBe('Ваш сеанс скоро закончится');
    expect(dialog.querySelector('[role="timer"]').textContent).toBe('10:00');
    expect(dialog.querySelector('[role="progressbar"]').getAttribute('aria-valuenow')).toBe('600');
    expect(dialog.querySelector('svg')).toBeNull();
    const button = dialog.querySelector('.lk-button--primary');
    expect(button.textContent.trim()).toBe('Продлить сеанс');
    button.click();
    expect(wrapper.emitted('extend-session')).toHaveLength(1);
    expect(wrapper.emitted('confirm-presence')).toBeUndefined();
  });

  it.each(['idle', 'renew'])('%s — при запросе блокирует кнопки, после ошибки разрешает выход', async mode => {
    const dialog = open(mode);
    const buttons = [...dialog.querySelectorAll('button')];
    expect(buttons).toHaveLength(2);
    await wrapper.setProps({ busy: true });
    expect(buttons.every(button => button.disabled)).toBe(true);
    await wrapper.setProps({ busy: false, error: 'Нет связи' });
    expect(dialog.querySelector('[role="alert"]').textContent).toBe('Нет связи');
    expect(buttons.every(button => !button.disabled)).toBe(true);
    await wrapper.setProps({ timeRemaining: -1 });
    expect(dialog.querySelector('[role="timer"]').textContent).toBe('00:00');
    expect(buttons[1].disabled).toBe(true);
    buttons[0].click();
    expect(wrapper.emitted('logout')).toHaveLength(1);
  });

  it.each(['idle', 'renew'])('%s — поверх обычных окон, без скрытого закрытия', mode => {
    const dialog = open(mode);
    const modal = wrapper.getComponent(BaseModal);
    const overlay = dialog.closest('.base-modal-overlay');
    expect(overlay.style.zIndex).toBe('25800');
    expect(modal.props('sheetSwipe')).toBe(false);
    expect(dialog.querySelector('.sheet-handle, .base-modal__close')).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    overlay.dispatchEvent(new MouseEvent('mousedown'));
    overlay.dispatchEvent(new MouseEvent('mouseup'));
    expect(modal.emitted('close')).toBeUndefined();
    expect(wrapper.emitted('logout')).toBeUndefined();
  });
});
