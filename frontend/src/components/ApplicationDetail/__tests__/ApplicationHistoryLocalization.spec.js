import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { downloadExcelSheet } from '@/utils/excelSheet';
import ApplicationHistory from '../ApplicationHistory.vue';

vi.mock('@/utils/excelSheet', () => ({ downloadExcelSheet: vi.fn().mockResolvedValue(undefined) }));

describe('Русские подписи истории заявки', () => {
  it('использует одни подписи действий и статусов на экране и в Excel', async () => {
    setActivePinia(createPinia());
    const wrapper = mount(ApplicationHistory, {
      props: { applicationId: 7, applicationNumber: '20261130/003' },
      global: { stubs: { teleport: true } },
    });
    const event = (id, action_type, data) => ({
      id, action_type, user_id: 1, user_name: 'Учебный оператор',
      created_at: '2026-12-01T06:25:40Z', ...data,
    });
    await wrapper.setData({
      showModal: true,
      history: [
        event(1, 'assignments_changed'),
        event(2, 'file_delete', { old_value: 'drawings_1.pdf' }),
        event(3, 'supplement_accepted', { old_value: 'approved', new_value: 'accepted', metadata: { number: 2 } }),
        event(4, 'confirmation_change', { old_value: 'pending', new_value: 'rejected' }),
        event(5, 'future_event', { comment: 'Оставить как есть' }),
        event(6, 'constructor'),
      ],
    });

    const actions = [
      'Обновил(-а) состав заявки, посты или места разгрузки',
      'Удалил(-а) файл заявки',
      'Принял(-а) дополнение (№2)',
      'Статус согласования изменился',
      'Другое действие по заявке',
      'Другое действие по заявке',
    ];
    expect(wrapper.findAll('.action-text').map(row => row.text())).toEqual(actions);
    expect(wrapper.findAll('.old-status').map(row => row.text())).toEqual(['Согласовано', 'Согласование']);
    expect(wrapper.findAll('.new-status').map(row => row.text())).toEqual(['Принято', 'Не согласовано']);

    await wrapper.vm.exportToExcel();
    const [sheet] = downloadExcelSheet.mock.calls[0];
    expect(sheet.rows.map(row => row[2])).toEqual(actions);
    expect(sheet.rows[1][3]).toBe('drawings_1.pdf');
    expect(sheet.rows[2].slice(3, 5)).toEqual(['Согласовано', 'Принято']);
    expect(sheet.rows[3].slice(3, 5)).toEqual(['Согласование', 'Не согласовано']);
    expect(sheet.rows[4][5]).toBe('Оставить как есть');
  });
});
