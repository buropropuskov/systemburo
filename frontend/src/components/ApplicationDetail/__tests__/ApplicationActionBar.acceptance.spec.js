import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));

import ApplicationActionBar from '../ApplicationActionBar.vue';
import { apiRequest } from '@/api/client';

const approve = '[data-testid="app-detail-button-approve"]';
const takeToWork = '[data-testid="app-detail-button-take-to-work"]';

function mountBar(status = 'Непрочитано', responsibleUsers = [{ id: 1, approval_status: 'pending' }]) {
  return mount(ApplicationActionBar, {
    props: {
      application: { id: 1, confirmation: 'Согласовано', status },
      currentUserId: 1,
      responsibleUsers,
      isApprover: true,
    },
  });
}

function alreadyInWork() {
  return {
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ success: false, error: 'Application is already in work' }),
  };
}

describe('Согласование и принятие с двух открытых карточек', () => {
  beforeEach(() => apiRequest.mockReset().mockResolvedValue({ ok: true }));

  it('в принятой заявке показывает и отправляет только согласование', async () => {
    const wrapper = mountBar('В работе');

    expect(wrapper.get(approve).text()).toBe('Согласовать');
    await wrapper.get(approve).trigger('click');
    await flushPromises();

    expect(apiRequest.mock.calls.map(([path]) => path)).toEqual(['/applications/1/approve']);
    expect(wrapper.emitted('action-completed')).toEqual([[{
      success: true,
      message: 'Заявка уже в работе. Ваше согласование учтено.',
      type: 'success',
    }]]);
    wrapper.unmount();
  });

  it('после ответа другой карточки сохраняет голос и сообщает, что заявка уже в работе', async () => {
    apiRequest.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(alreadyInWork());
    const wrapper = mountBar();

    expect(wrapper.get(approve).text()).toBe('Согласовать и принять');
    await wrapper.get(approve).trigger('click');
    await flushPromises();

    expect(apiRequest.mock.calls.map(([path]) => path))
      .toEqual(['/applications/1/approve', '/applications/1/take-to-work']);
    expect(wrapper.emitted('action-completed')).toEqual([[{
      success: true,
      refresh: true,
      message: 'Заявка уже в работе. Ваше согласование учтено.',
      type: 'success',
    }]]);
    wrapper.unmount();
  });

  it('при повторе кнопки «Принять» обновляет карточку без сообщения о своём принятии', async () => {
    apiRequest.mockResolvedValueOnce(alreadyInWork());
    const wrapper = mountBar('Непрочитано', []);

    await wrapper.get(takeToWork).trigger('click');
    await flushPromises();

    expect(apiRequest.mock.calls.map(([path]) => path)).toEqual(['/applications/1/take-to-work']);
    expect(wrapper.emitted('action-completed')).toEqual([[{
      success: false,
      refresh: true,
      message: 'Заявка уже в работе.',
      type: 'info',
    }]]);
    wrapper.unmount();
  });
});
