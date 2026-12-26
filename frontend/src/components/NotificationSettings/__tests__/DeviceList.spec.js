import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { deviceAction, listUserDevices, renameDevice, revokeUserDevice } from '@/api/devices';
import { beginLogout, invalidateTab } from '@/utils/sessionSync';
import { closePushNotifications } from '@/utils/webPushSubscription';
import DeviceList from '../DeviceList.vue';
import AdminUserDevices from '@/components/admin/AdminUserDevices.vue';

vi.mock('@/api/devices', () => ({
  deviceAction: vi.fn(), listUserDevices: vi.fn(), revokeUserDevice: vi.fn(), renameDevice: vi.fn(),
}));
vi.mock('@/utils/sessionSync', () => ({ sessionStamp: () => 'same', beginLogout: vi.fn(), invalidateTab: vi.fn() }));
vi.mock('@/utils/webPushSubscription', () => ({ closePushNotifications: vi.fn().mockResolvedValue(true) }));
const notify = vi.fn();
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }));

const here = { id: 1, current: true, session_active: true, label: 'Этот браузер' };
const other = { id: 2, is_personal: true, session_active: true, label: 'Телефон', push_enabled: true };
const global = { stubs: { teleport: true } };
let wrapper;
const confirm = () => wrapper.get('[data-testid="device-confirm"]').trigger('click');
const open = i => wrapper.findAll('.webpush__device')[i].trigger('click');
const start = () => {
  wrapper = mount(DeviceList, { props: { devices: [here, other] }, global });
};

describe('Управление устройствами', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
  });
  afterEach(() => wrapper?.unmount());

  it('переименовывает выбранное устройство без изменения режима', async () => {
    start();
    await open(1);
    const save = wrapper.get('.lk-button--primary');
    expect(save.element.disabled).toBe(true);
    await wrapper.get('#device-name').setValue('  Подробнее  ');
    await save.trigger('click');
    await flushPromises();
    expect(renameDevice).toHaveBeenCalledWith(2, 'Подробнее');
    expect(deviceAction).not.toHaveBeenCalled();
  });

  it('предупреждает о фоновой доставке при завершении отдельного входа', async () => {
    start();
    await open(1);
    await wrapper.get('.option button').trigger('click');
    expect(wrapper.text()).toContain('могут продолжить приходить');
    expect(deviceAction).not.toHaveBeenCalled();
    await confirm();
    expect(deviceAction).toHaveBeenCalledWith(2, 'end-session');
    expect(invalidateTab).not.toHaveBeenCalled();
  });

  it('отключает доставку удалённо после подтверждения', async () => {
    start();
    await open(1);
    await wrapper.get('input[type="checkbox"]').setValue(false);
    expect(deviceAction).not.toHaveBeenCalled();
    await confirm();
    expect(deviceAction).toHaveBeenCalledWith(2, 'disable-push');
    expect(invalidateTab).not.toHaveBeenCalled();
  });

  it('при удалении текущего устройства закрывает локальный вход и остальные вкладки', async () => {
    start();
    await open(0);
    await wrapper.get('button.revoke').trigger('click');
    expect(deviceAction).not.toHaveBeenCalled();
    await confirm();
    await flushPromises();
    expect(deviceAction).toHaveBeenCalledWith(1, 'revoke');
    expect(beginLogout).toHaveBeenCalledOnce();
    expect(invalidateTab).toHaveBeenCalledOnce();
    expect(closePushNotifications).toHaveBeenCalledOnce();
  });

  it('завершает лишь подтверждённые прочие входы и сообщает о частичном отказе', async () => {
    const devices = [here, other, { ...other, id: 3 }, { ...other, id: 4, session_active: false }];
    wrapper = mount(DeviceList, { props: { devices }, global });
    deviceAction.mockRejectedValueOnce(new Error());
    await wrapper.get('.others button').trigger('click');
    await wrapper.setProps({ devices: [...devices, { ...other, id: 5 }] });
    await confirm();
    await flushPromises();
    expect(deviceAction.mock.calls).toEqual([[2, 'end-session'], [3, 'end-session']]);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(invalidateTab).not.toHaveBeenCalled();
  });

  it('в карточке пользователя доступен только отзыв с подтверждением и повторным чтением', async () => {
    listUserDevices.mockResolvedValueOnce([other]).mockResolvedValueOnce([]);
    wrapper = mount(AdminUserDevices, { props: { userId: 18 }, global });
    await flushPromises();
    expect(listUserDevices).toHaveBeenCalledWith(18);
    await open(0);
    expect(wrapper.find('input').exists()).toBe(false);
    expect(wrapper.find('.others').exists()).toBe(false);
    await wrapper.get('.lk-button--ghost').trigger('click');
    expect(revokeUserDevice).not.toHaveBeenCalled();
    await open(0);
    await confirm();
    await flushPromises();
    expect(revokeUserDevice).toHaveBeenCalledWith(18, 2);
    expect(listUserDevices).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain('Нет подключённых устройств');
    expect(deviceAction).not.toHaveBeenCalled();
  });
});
