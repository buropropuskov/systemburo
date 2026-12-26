import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SessionPolicySettings from '../SessionPolicySettings.vue';

const { apiRequest, notify } = vi.hoisted(() => ({ apiRequest: vi.fn(), notify: vi.fn() }));
vi.mock('@/api/client', () => ({ apiRequest }));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }));

const endpoint = '/settings/session-policy';
const policy = { session_hours: 16, warning_minutes: 10, idle_minutes: 30, grace_minutes: 5 };
const response = (value = policy) => ({ ok: true, json: async () => ({ ...value }) });

async function openSettings() {
  apiRequest.mockResolvedValueOnce(response({ ...policy, updated_at: 'extra' }));
  const wrapper = mount(SessionPolicySettings);
  await flushPromises();
  return wrapper;
}

describe('Настройки сеанса', () => {
  beforeEach(() => {
    apiRequest.mockReset();
    notify.mockReset();
  });

  it('показывает загрузку, при отказе предлагает повторить без подстановки значений', async () => {
    apiRequest.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce(response());
    const wrapper = mount(SessionPolicySettings);
    expect(wrapper.get('[role="status"]').text()).toContain('Загрузка');
    expect(wrapper.find('form').exists()).toBe(false);
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('Не удалось загрузить');
    expect(wrapper.find('form').exists()).toBe(false);
    await wrapper.get('button').trigger('click');
    await flushPromises();
    expect(apiRequest).toHaveBeenCalledTimes(2);
    expect(apiRequest).toHaveBeenLastCalledWith(endpoint, { method: 'GET' });
    for (const [field, value] of Object.entries(policy)) {
      expect(wrapper.get('#' + field).element.value).toBe(String(value));
    }
    expect(wrapper.text()).toContain('при следующем входе');
    expect(wrapper.text()).toContain('35 минут бездействия');
  });

  it.each([
    ['session_hours', '0'],
    ['idle_minutes', '-1'],
    ['grace_minutes', '1.5'],
    ['warning_minutes', ''],
    ['warning_minutes', '60'],
    ['warning_minutes', '61'],
  ])('отклоняет %s со значением «%s» даже при отправке формы с клавиатуры', async (field, value) => {
    const wrapper = await openSettings();
    await wrapper.get('#session_hours').setValue('1');
    await wrapper.get('#' + field).setValue(value);
    expect(wrapper.get('button').element.disabled).toBe(true);
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    await wrapper.get('form').trigger('submit');
    expect(apiRequest).toHaveBeenCalledTimes(1);
  });

  it('отправляет только четыре значения числами и исключает повторную отправку', async () => {
    const wrapper = await openSettings();
    const update = { session_hours: 1, warning_minutes: 59, idle_minutes: 20, grace_minutes: 1 };
    for (const [field, value] of Object.entries(update)) {
      await wrapper.get('#' + field).setValue(String(value));
    }
    expect(wrapper.text()).toContain('21 минуту бездействия');
    let complete;
    apiRequest.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    await wrapper.get('form').trigger('submit');
    expect(wrapper.get('button').element.disabled).toBe(true);
    await wrapper.get('form').trigger('submit');
    expect(apiRequest).toHaveBeenCalledTimes(2);
    expect(apiRequest).toHaveBeenLastCalledWith(endpoint, { method: 'PUT', body: JSON.stringify(update) });
    complete(response(update));
    await flushPromises();
    expect(notify).toHaveBeenCalledWith({ prefix: 'Настройки сеанса сохранены' });
    expect(wrapper.get('button').element.disabled).toBe(false);
  });

  it.each([{ ok: false }, response({ session_hours: 2 })])('сохраняет ввод при ошибке ответа и разрешает повторить', async result => {
    const wrapper = await openSettings();
    apiRequest.mockResolvedValueOnce(result).mockResolvedValueOnce(response({ ...policy, grace_minutes: 2 }));
    await wrapper.get('#grace_minutes').setValue('2');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(wrapper.get('#grace_minutes').element.value).toBe('2');
    expect(wrapper.get('button').element.disabled).toBe(false);
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('32 минуты бездействия');
    expect(notify).toHaveBeenLastCalledWith({ prefix: 'Настройки сеанса сохранены' });
  });
});
