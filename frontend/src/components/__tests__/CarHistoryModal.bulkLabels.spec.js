import { describe, it, expect, beforeEach, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { downloadExcelSheet } from '@/utils/excelSheet';

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([]) }),
}));
vi.mock('@/utils/excelSheet', () => ({ downloadExcelSheet: vi.fn().mockResolvedValue(undefined) }));

import CarHistoryModal from '../CarHistoryModal.vue';

// Групповые операции над таблицами проходной (#1194 S1/S6): moved_between_tables и
// unbound_from_table не должны рендериться сырым action_type (урок #951/#1085).
describe('CarHistoryModal - лейблы групповых операций (#1194 S6)', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('moved_between_tables -> русский лейбл и dot-update', () => {
    const wrapper = mount(CarHistoryModal, {
      props: { carId: 1 },
      global: { stubs: { LoaderSpinner: true, teleport: true } },
    });
    expect(wrapper.vm.getActionText({ action_type: 'moved_between_tables' })).toBe('Перенесён между таблицами');
    expect(wrapper.vm.getActionClass('moved_between_tables')).toBe('dot-update');
  });

  it('unbound_from_table -> русский лейбл и dot-deactivate', () => {
    const wrapper = mount(CarHistoryModal, {
      props: { carId: 1 },
      global: { stubs: { LoaderSpinner: true, teleport: true } },
    });
    expect(wrapper.vm.getActionText({ action_type: 'unbound_from_table' })).toBe('Снят с таблицы');
    expect(wrapper.vm.getActionClass('unbound_from_table')).toBe('dot-deactivate');
  });

  it('показывает изменение мест разгрузки по-русски в истории и в Excel', async () => {
    const wrapper = mount(CarHistoryModal, {
      props: { carId: 1, carNumber: 'А 123 АА 77' },
      global: { stubs: { LoaderSpinner: true, teleport: true } },
    });
    await flushPromises();
    await wrapper.setData({ history: [{
      id: 8,
      car_id: 1,
      action_type: 'data_changed',
      field_name: 'unload_places',
      old_value: 'Площадка, Дебаркадер',
      new_value: 'Площадка',
      created_at: '2026-12-01T06:25:40Z',
    }] });

    expect(wrapper.find('.action-text').text()).toBe('Изменены места разгрузки');
    expect(wrapper.find('.field-name').text()).toBe('Поле: Места разгрузки');
    expect(wrapper.find('.timeline-dot').classes()).toContain('dot-update');

    await wrapper.vm.exportToExcel();
    const [sheet] = downloadExcelSheet.mock.calls[0];
    expect(sheet.rows[0].slice(2, 8)).toEqual([
      'Изменены места разгрузки', '', 'Данные обновлены',
      'Площадка, Дебаркадер', 'Площадка', 'Места разгрузки',
    ]);
  });
});
