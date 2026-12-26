import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { mount, flushPromises } from '@vue/test-utils';
import UserControl from '../UserControl.vue';
import { usePermissionsStore } from '@/stores/permissions';
import { listUserDevices } from '@/api/devices';

const actor = vi.hoisted(() => ({ username: 'operator', isImpersonating: false, isSuperAdmin: false }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => actor }));
vi.mock('@/api/devices', () => ({ listUserDevices: vi.fn().mockResolvedValue([]) }));
vi.mock('@/api/client', () => ({ apiRequest: vi.fn().mockResolvedValue({ ok: true, json: async () => [] }) }));
vi.mock('@/api/settings', () => ({ getPasswordPolicy: vi.fn().mockResolvedValue({ min_length: 8 }) }));
vi.mock('@/utils/notificationSound', () => ({ playPreset: vi.fn() }));

const person = { id: 8, username: 'employee', is_active: true };
const tab = '[data-testid="user-tab-devices"]';
describe('Карточка пользователя — устройства', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
    actor.isImpersonating = false;
    actor.isSuperAdmin = false;
    usePermissionsStore().mode = 'admin';
  });

  it('показывает вкладку только при явном разрешении и запрашивает устройства по нажатию', async () => {
    const permissions = usePermissionsStore();
    const wrapper = mount(UserControl, {
      props: { allUsers: [person] },
      global: { stubs: { teleport: true } },
    });
    wrapper.vm.selectUser(person);
    await flushPromises();
    expect(wrapper.find(tab).exists()).toBe(false);
    permissions.effective['action.devices.revoke'] = { source: 'override', value: 'allow' };
    await flushPromises();
    expect(listUserDevices).not.toHaveBeenCalled();
    await wrapper.get(tab).trigger('click');
    await flushPromises();
    expect(listUserDevices).toHaveBeenCalledWith(8);
    permissions.denied.add('page.admin.users');
    await flushPromises();
    expect(wrapper.find(tab).exists()).toBe(false);
    expect(wrapper.find('.device-list').exists()).toBe(false);
    wrapper.unmount();
  });

  it('при замещении и для равных или старших администраторов вкладка скрыта', () => {
    const visible = selectedUser => UserControl.computed.canRevokeDevices.call({ selectedUser });
    usePermissionsStore().effective['action.devices.revoke'] = { source: 'override', value: 'allow' };
    expect(visible(person)).toBe(true);
    expect(visible({ ...person, is_admin: true })).toBe(false);
    expect(visible({ ...person, username: actor.username })).toBe(false);
    actor.isImpersonating = true;
    expect(visible(person)).toBe(false);
    actor.isImpersonating = false;
    actor.isSuperAdmin = true;
    usePermissionsStore().mode = 'super';
    expect(visible({ ...person, is_admin: true })).toBe(true);
    expect(visible({ ...person, is_super_admin: true })).toBe(false);
  });
});
