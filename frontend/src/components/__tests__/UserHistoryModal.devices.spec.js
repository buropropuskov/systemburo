import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { apiRequest } from '@/api/client';
import { downloadDirectoryHistory } from '@/utils/directoryHistoryExcel';
import UserHistoryModal from '../UserHistoryModal.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/utils/directoryHistoryExcel', () => ({ downloadDirectoryHistory: vi.fn() }));

describe('История пользователя — устройства', () => {
  it('показывает действия по-русски, находит их по названию и передаёт подпись в Excel', async () => {
    const labels = {
      device_renamed: 'Изменено название устройства',
      device_mode_changed: 'Изменены настройки устройства',
      device_push_disabled: 'Отключены пуш-уведомления на устройстве',
      device_session_ended: 'Завершён сеанс на устройстве',
      device_revoked: 'Устройство удалено из списка',
      device_admin_revoked: 'Администратор отозвал доступ для устройства',
    };
    const history = Object.keys(labels).map((action_type, index) => ({
      id: index + 1,
      action_type,
      details: { user_device_id: 7, result: 'success' },
      actor_user_id: 3,
      actor_name: 'Пользователь',
      created_at: `2026-01-15T12:00:0${index}Z`,
    }));
    apiRequest.mockResolvedValue({ ok: true, json: async () => history });
    const wrapper = mount(UserHistoryModal, {
      props: { user: { id: 11, username: 'test' }, currentUserName: 'Администратор' },
      global: { plugins: [createPinia()], stubs: { teleport: true } },
    });
    try {
      await flushPromises();
      expect(wrapper.findAll('.action-text').map(el => el.text()).sort()).toEqual(Object.values(labels).sort());
      expect(wrapper.text()).not.toMatch(/device_|success/);
      await wrapper.get('.search-input').setValue('отозвал доступ');
      expect(wrapper.findAll('.action-text').map(el => el.text())).toEqual([labels.device_admin_revoked]);
      await wrapper.vm.exportToExcel();
      expect(downloadDirectoryHistory.mock.calls[0][0].rows).toEqual([
        [expect.any(String), 'Пользователь', labels.device_admin_revoked, '', 'device_admin_revoked', 6],
      ]);
    } finally {
      wrapper.unmount();
    }
  });
});
