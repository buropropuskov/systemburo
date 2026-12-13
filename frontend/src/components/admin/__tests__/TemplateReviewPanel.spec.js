import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import TemplateReviewPanel from '../TemplateReviewPanel.vue';

const employee = { field_path: 'employee.last_name', cell_ref: 'B24', is_list_field: true };
const item = { field_path: 'item.name', cell_ref: 'B42', is_list_field: true };
const form = { listStartRow: 24, listEndRow: 38, maxListRows: 15, itemsMaxListRows: 8 };
const fieldGroups = [
  {
    group: 'employee',
    fields: [
      { path: 'employee.last_name', label: 'Фамилия', is_list: true },
      { path: 'employee.citizenship', label: 'Гражданство', is_list: true },
    ],
  },
  { group: 'car', fields: [{ path: 'car.car_number', label: 'Номер ТС', is_list: true }] },
  {
    group: 'item',
    fields: [
      { path: 'item.name', label: 'Наименование', is_list: true },
      { path: 'item.count', label: 'Количество', is_list: true },
    ],
  },
];

function panel(props = {}) {
  return mount(TemplateReviewPanel, {
    props: {
      attachmentType: 'people',
      fieldGroups,
      mappings: [employee],
      form,
      result: { count: 3, items_count: 2 },
      ...props,
    },
  });
}

describe('TemplateReviewPanel', () => {
  it('показывает только непривязанные поля доступного списка, без оценки содержимого файла', () => {
    const wrapper = panel();
    expect(wrapper.get('[role="status"]').text()).toContain('3 записи');
    expect(wrapper.text()).toContain('Поле «Гражданство» не привязано');
    expect(wrapper.text()).not.toMatch(/Фамилия|Номер ТС|Наименование|Количество|Оборудование|отсутствует|✓/);
    expect(wrapper.find('details').exists()).toBe(false);
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });

  it('сравнивает размер длинного примера с шаблоном, не обещая номера строк или число страниц', () => {
    const wrapper = panel({
      mappings: [employee, item],
      long: true,
      result: { count: 71, items_count: 2 },
    });
    const text = wrapper.get('[role="status"]').text();
    expect(text).toContain('71 запись · на 56 больше, чем в шаблоне');
    expect(text).toContain('Оборудование');
    expect(text).toContain('2 записи');
    expect(wrapper.text()).toContain('Поле «Количество» не привязано');
    expect(wrapper.text()).not.toMatch(/24–94|98–99|\d+ страниц|заголовки повторяются/);
  });

  it('отличает вторую таблицу от собственного списка ТМЦ и учитывает отключение диапазона', async () => {
    const wrapper = panel({ mappings: [employee, item], form: { ...form, itemsMaxListRows: 0 } });
    expect(wrapper.text()).not.toMatch(/Оборудование|Количество/);
    await wrapper.setProps({ attachmentType: 'items', form });
    expect(wrapper.text()).toContain('Список ТМЦ');
    expect(wrapper.text()).toContain('Поле «Количество» не привязано');
    expect(wrapper.text()).not.toMatch(/Гражданство|Оборудование|2 записи/);
  });

  it('сворачивает общие и списочные поля, пересчитывает при изменении привязок', async () => {
    const wrapper = panel({
      attachmentType: 'cars',
      fieldGroups: [
        ...fieldGroups,
        { group: 'app_items', fields: [{ path: 'app_items.names', label: 'Наименования' }] },
        { group: 'custom', fields: [{ path: 'custom.8', label: 'Код' }] },
      ],
      mappings: [{ field_path: 'custom.8', cell_ref: '' }],
    });
    expect(wrapper.get('details').element.open).toBe(false);
    expect(wrapper.get('summary').text()).toContain('Без привязки · 3');
    expect(wrapper.text()).toContain('Поле «Номер ТС» не привязано');
    expect(wrapper.text()).toContain('Поле «Наименования» не привязано');
    expect(wrapper.text()).toContain('Поле «Код» не привязано');
    await wrapper.setProps({
      mappings: [
        { field_path: 'car.car_number', cell_ref: 'B19', is_list_field: true },
        { field_path: 'custom.8', cell_ref: 'C2' },
        { field_path: 'app_items.names', cell_ref: 'C2' },
      ],
    });
    expect(wrapper.text()).toContain('Список автомобилей');
    expect(wrapper.text()).not.toMatch(/Без привязки|не привязано/);
  });

  it('передаёт выбор размера и скачивание родителю, не меняет выбранный размер самостоятельно', async () => {
    const wrapper = panel();
    const short = wrapper.get('[aria-label="Короткий список"]');
    const long = wrapper.get('[aria-label="Длинный список"]');
    await long.trigger('click');
    expect(short.attributes('aria-pressed')).toBe('true');
    await wrapper.setProps({ long: true });
    expect(long.attributes('aria-pressed')).toBe('true');
    await short.trigger('click');
    expect(wrapper.emitted('sample')).toEqual([[true], [false]]);
    await wrapper.get('button.lk-button--ghost').trigger('click');
    expect(wrapper.emitted('download')).toEqual([[]]);
  });

  it('во время загрузки и при ошибке скрывает прежний результат и скачивание', async () => {
    const wrapper = panel({ loading: true });
    expect(wrapper.get('[role="status"]').text()).toContain('Готовим пример');
    expect(wrapper.findAll('button').every(button => button.element.disabled)).toBe(true);
    expect(wrapper.text()).not.toMatch(/Скачать пример|3 записи/);
    await wrapper.setProps({ loading: false, error: 'Не удалось добавить строку 39' });
    expect(wrapper.get('[role="alert"]').text()).toContain('Не удалось добавить строку 39');
    expect(wrapper.text()).not.toMatch(/Скачать пример|3 записи|Гражданство/);
    await wrapper.get('button.review-edit').trigger('click');
    expect(wrapper.emitted('edit')).toEqual([[]]);
    await wrapper.get('[aria-label="Короткий список"]').trigger('click');
    expect(wrapper.emitted('sample')).toEqual([[false]]);
  });

  it('не показывает скачивание до получения первого примера и отличает ноль от пропущенного числа', async () => {
    const wrapper = panel({ result: null, mappings: [employee, item] });
    expect(wrapper.text()).not.toContain('Скачать пример');
    await wrapper.setProps({ result: { count: 0 } });
    expect(wrapper.text()).toContain('0 записей');
    expect(wrapper.text()).not.toContain('Оборудование');
  });
});
