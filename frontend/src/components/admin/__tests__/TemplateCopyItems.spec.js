import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { listTemplateSources, listTemplates } from '@/api/attachment-templates';
import BaseDropdown from '@/components/ui/BaseDropdown.vue';
import TemplateCopyDialog from '../TemplateCopyDialog.vue';

vi.mock('@/api/attachment-templates', () => ({
  listTemplateSources: vi.fn(),
  listTemplates: vi.fn(),
  listCustomFields: vi.fn(),
}));

const field = (cell, path, list = false) => ({ cell_ref: cell, field_path: path, is_list_field: list });
const number = field('A4', 'application.application_number');
const cars = field('I21', 'app_cars.marks_numbers');
const items = [field('B54', 'item.name', true), field('C54', 'item.count', true)];
const form = { listStartRow: 8, listEndRow: 12, maxListRows: 5, itemsMaxListRows: 0 };
const primary = { list_start_row: 30, list_end_row: 45, max_list_rows: 16 };

let wrapper;
const control = id => wrapper.get(`[data-testid="copy-${id}"]`);
afterEach(() => {
  wrapper?.unmount();
  vi.resetAllMocks();
});

async function compare({ source = {}, props = {}, replace = false, params = true } = {}) {
  const template = {
    id: 7, list_start_row: 0, list_end_row: 0, max_list_rows: 0,
    items_list_start_row: 0, items_list_end_row: 0, items_max_list_rows: 8,
    concat_separator: ' / ', mappings: items, ...source,
  };
  listTemplateSources.mockResolvedValue([{
    template_id: 7, unique_attachment_id: 2, attachment_name: 'Работы', mappings_count: template.mappings.length,
  }]);
  listTemplates.mockResolvedValue([template]);
  wrapper = mount(TemplateCopyDialog, {
    props: {
      uniqueAttachmentId: 2, currentId: 8, attachmentType: 'people', fieldGroups: [],
      mappings: [number], form: { ...form }, separator: ', ', ...props,
    },
    global: { stubs: { Teleport: true, transition: false } },
  });
  await flushPromises();
  wrapper.getComponent(BaseDropdown).vm.$emit('update:modelValue', 7);
  await flushPromises();
  if (replace) await control('replace').trigger('click');
  if (!params) await control('params').get('input').setValue(false);
  await control('compare').trigger('click');
  await flushPromises();
  expect(control('preview').exists()).toBe(true);
  expect(wrapper.emitted('apply')).toBeUndefined();
}

async function apply(mappings, expectedForm, separator) {
  expect(control('apply').element.disabled).toBe(false);
  await control('apply').trigger('click');
  expect(wrapper.emitted('apply')).toEqual([[{ mappings, form: expectedForm, separator }]]);
}

describe('Копирование привязок ТМЦ', () => {
  it('добавляет отдельную таблицу ТМЦ, сохраняя границы сотрудников и привязки черновика', async () => {
    await compare();
    expect(wrapper.text()).not.toContain('неверно заданы');
    expect(control('preview').text()).not.toContain('Пропущено');
    await apply([number, ...items], { ...form, itemsMaxListRows: 8 }, ' / ');
    expect(wrapper.props('form')).toEqual(form);
    expect(wrapper.props('mappings')).toEqual([number]);
  });

  it('при замене всех привязок переносит автомобиль и ТМЦ по старым границам без сотрудников', async () => {
    await compare({
      replace: true,
      source: {
        items_list_start_row: 54, items_list_end_row: 61, items_max_list_rows: 0, mappings: [cars, ...items],
      },
    });
    expect(wrapper.text()).not.toContain('неверно заданы');
    await apply([cars, ...items], { ...form, itemsMaxListRows: 8 }, ' / ');
  });

  it('отличает ошибочные границы сотрудников от отсутствующего списка', async () => {
    await compare({ source: { list_start_row: 30, list_end_row: 15, mappings: [cars, ...items] } });
    expect(wrapper.text()).toContain('неверно заданы строки основного списка');
    await apply([number, cars], form, ', ');
  });

  it('предупреждает об ошибке ТМЦ и переносит корректный список сотрудников', async () => {
    const person = field('B30', 'employee.last_name', true);
    await compare({
      source: {
        ...primary, items_list_start_row: 61, items_list_end_row: 54, items_max_list_rows: 0,
        mappings: [person, ...items],
      },
    });
    expect(wrapper.text()).toContain('неверно заданы строки таблицы ТМЦ');
    await apply([number, person], { listStartRow: 30, listEndRow: 45, maxListRows: 16, itemsMaxListRows: 0 }, ' / ');
  });

  it('без переноса параметров использует размер ТМЦ черновика и пропускает повторы', async () => {
    const existing = { ...form, itemsMaxListRows: 4 };
    await compare({ params: false, props: { form: existing, mappings: [number, items[0]] } });
    await apply([number, ...items], existing, ', ');
  });

  it('объясняет пропуск ТМЦ без переноса параметров и не заменяет черновик пустым набором', async () => {
    await compare({ params: false, replace: true });
    expect(wrapper.text()).toContain('Привязки ТМЦ пропущены. В черновике не задан размер таблицы ТМЦ');
    expect(control('apply').element.disabled).toBe(true);
    await control('apply').trigger('click');
    expect(wrapper.emitted('apply')).toBeUndefined();
  });

  it('сохраняет основной список вложения типа ТМЦ без второй таблицы', async () => {
    await compare({
      props: { attachmentType: 'items' },
      source: { list_start_row: 54, list_end_row: 61, max_list_rows: 8, items_max_list_rows: 0 },
    });
    expect(wrapper.text()).not.toContain('Привязки ТМЦ пропущены');
    await apply([number, ...items], { listStartRow: 54, listEndRow: 61, maxListRows: 8, itemsMaxListRows: 0 }, ' / ');
  });

  it('не применяет привязки, если ТМЦ перекрывает оставленный список сотрудников', async () => {
    await compare({ props: { form: { ...form, listStartRow: 50, listEndRow: 54 } } });
    expect(wrapper.text()).toContain('пересекается с основным списком');
    expect(control('apply').element.disabled).toBe(true);
    await control('apply').trigger('click');
    expect(wrapper.emitted('apply')).toBeUndefined();
  });

  it('не объединяет удалённые друг от друга строки ТМЦ за пределами размера таблицы', async () => {
    await compare({
      props: { mappings: [field('B39', 'item.name', true)], form: { ...form, itemsMaxListRows: 2 } },
    });
    expect(wrapper.text()).toContain('выходят за границы таблицы');
    expect(control('apply').element.disabled).toBe(true);
    expect(wrapper.emitted('apply')).toBeUndefined();
  });

  it('дополняет список сотрудников, не обнуляя имеющийся размер ТМЦ', async () => {
    const employee = field('B30', 'employee.last_name', true);
    await compare({
      props: { mappings: items, form: { ...form, itemsMaxListRows: 8 } },
      source: { ...primary, items_max_list_rows: 0, mappings: [employee] },
    });
    await apply([...items, employee], { listStartRow: 30, listEndRow: 45, maxListRows: 16, itemsMaxListRows: 8 }, ' / ');
  });

  it('показывает занятый столбец ТМЦ до применения и сохраняет черновик', async () => {
    const current = [field('B55', 'application.application_number')];
    await compare({ props: { mappings: current } });
    expect(wrapper.text()).toContain('В столбце B таблицы ТМЦ привязки перекрывают друг друга');
    expect(control('apply').element.disabled).toBe(true);
    await control('apply').trigger('click');
    expect(wrapper.emitted('apply')).toBeUndefined();
    expect(current).toEqual([field('B55', 'application.application_number')]);
  });

  it('оставляет возможность объединить обычные поля в одной ячейке', async () => {
    const current = [field('D55', 'application.application_number')];
    const other = field('D55', 'app_cars.marks_numbers');
    await compare({ props: { mappings: current }, source: { mappings: [...items, other] } });
    await apply([...current, ...items, other], { ...form, itemsMaxListRows: 8 }, ' / ');
  });

  it('не оставляет размер ТМЦ без привязок при замене с сохранением параметров', async () => {
    await compare({
      replace: true, params: false, props: { mappings: items, form: { ...form, itemsMaxListRows: 8 } },
      source: { mappings: [cars], items_max_list_rows: 0 },
    });
    expect(wrapper.text()).toContain('После замены у таблицы ТМЦ останется размер, но не будет привязок');
    expect(control('apply').element.disabled).toBe(true);
    await control('apply').trigger('click');
    expect(wrapper.emitted('apply')).toBeUndefined();
  });
});
