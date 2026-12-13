import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { listTemplateSources, listTemplates, listCustomFields } from '@/api/attachment-templates';
import BaseDropdown from '@/components/ui/BaseDropdown.vue';
import TemplateCopyDialog from '../TemplateCopyDialog.vue';

// В этом диалоге доступны только операции чтения.
vi.mock('@/api/attachment-templates', () => ({
  listTemplateSources: vi.fn(),
  listTemplates: vi.fn(),
  listCustomFields: vi.fn(),
}));

const sources = [
  { template_id: 7, unique_attachment_id: 4, attachment_name: 'Другой бланк', mappings_count: 7 },
  { template_id: 3, unique_attachment_id: 2, attachment_name: 'Текущий', mappings_count: 2 },
  { template_id: 1, unique_attachment_id: 2, attachment_name: 'Текущий', mappings_count: 0 },
  { template_id: 2, unique_attachment_id: 2, attachment_name: 'Текущий', mappings_count: 1 },
];
const form = { listStartRow: 1, listEndRow: 5, maxListRows: 5, itemsMaxListRows: 0 };
const mapping = (cell, path, list = false) => ({ cell_ref: cell, field_path: path, is_list_field: list });
const current = [mapping('A2', 'custom.8'), mapping('B4', 'application.number')];
const source = {
  id: 7,
  list_start_row: 24,
  list_end_row: 38,
  max_list_rows: 0,
  items_list_start_row: 42,
  items_list_end_row: 49,
  items_max_list_rows: 0,
  concat_separator: '',
  mappings: [
    mapping('A2', 'custom.1'),
    { id: 99, template_id: 7, ...mapping('A2', 'custom.2') },
    mapping('A2', 'custom.2'),
    mapping('A3', 'custom.3'),
    mapping('B24', 'employee.last_name', true),
    mapping('C24', 'car.number', true),
    mapping('B42', 'item.name', true),
  ],
};

let wrapper;
async function open(props = {}) {
  wrapper = mount(TemplateCopyDialog, {
    props: {
      uniqueAttachmentId: 2,
      currentId: 3,
      attachmentType: 'people',
      mappings: current,
      fieldGroups: [{
        group: 'custom',
        fields: [{ path: 'custom.8', label: 'Работы' }, { path: 'custom.9', label: 'Место работ' }],
      }],
      form,
      separator: ' / ',
      ...props,
    },
    global: { stubs: { Teleport: true, transition: false } },
  });
  await flushPromises();
}

const control = id => wrapper.get(`[data-testid="copy-${id}"]`);
const summary = () => control('preview').findAll('div').map(row => [row.get('dt').text(), row.get('dd').text()]);
async function select(id = 7) {
  wrapper.getComponent(BaseDropdown).vm.$emit('update:modelValue', id);
  await flushPromises();
}
async function compare() {
  await control('compare').trigger('click');
  await flushPromises();
}

describe('TemplateCopyDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    listTemplateSources.mockResolvedValue(sources);
    listTemplates.mockResolvedValue([{ id: 8, mappings: [] }, source]);
    listCustomFields.mockResolvedValue([
      { id: 1, label: 'Работы' },
      { id: 2, label: ' МЕСТО  работ ' },
      { id: 3, label: 'Нет пары' },
    ]);
  });
  afterEach(() => wrapper?.unmount());

  it('исключает текущий и пустые файлы, сначала предлагает свои версии', async () => {
    await open();
    const options = wrapper.getComponent(BaseDropdown).props('options');
    expect(options.map(o => o.template_id)).toEqual([2, 7]);
    expect(options[0].label).toBe('Текущий · версия 2');
    expect(options[1].label).toContain('версия 7');
    expect(control('compare').attributes('disabled')).toBeDefined();
    expect(listTemplates).not.toHaveBeenCalled();
    await control('cancel').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(wrapper.emitted('apply')).toBeUndefined();
  });

  it('сверяет пары после сопоставления по названию и дополняет только локальный черновик', async () => {
    await open({ currentId: 0 });
    expect(wrapper.getComponent(BaseDropdown).props('options').map(o => o.template_id)).toEqual([3, 2, 7]);
    await select();
    await compare();
    expect(listTemplates).toHaveBeenCalledWith(4);
    expect(listCustomFields).toHaveBeenCalledWith(4);
    expect(wrapper.emitted('apply')).toBeUndefined();
    expect(summary()).toEqual([
      ['Будут добавлены', '3'],
      ['Уже есть в черновике', '1'],
      ['Повторы в источнике', '1'],
      ['Пропущено из других списков', '1'],
      ['Дополнительные поля без пары', '1'],
      ['Границы и разделитель', 'Перенести'],
    ]);
    expect(control('apply').text()).toBe('Добавить 3 привязки');
    await control('apply').trigger('click');
    expect(wrapper.emitted('apply')).toEqual([[{
      mappings: [
        ...current,
        mapping('A2', 'custom.9'),
        mapping('B24', 'employee.last_name', true),
        mapping('B42', 'item.name', true),
      ],
      form: { listStartRow: 24, listEndRow: 38, maxListRows: 15, itemsMaxListRows: 8 },
      separator: '',
    }]]);
    expect(current).toHaveLength(2);
    expect(form.listStartRow).toBe(1);
    expect(source.mappings[1].field_path).toBe('custom.2');
  });

  it('возвращается к выбору без изменений и заменяет привязки без переноса параметров', async () => {
    await open();
    await select();
    await compare();
    await control('cancel').trigger('click');
    expect(wrapper.emitted('apply')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
    await control('replace').trigger('click');
    await control('params').get('input').setValue(false);
    await compare();
    expect(summary()).toContainEqual(['Будут заменены', '2']);
    expect(summary()).toContainEqual(['Пропущено из других списков', '2']);
    await control('apply').trigger('click');
    expect(wrapper.emitted('apply')).toEqual([[{
      mappings: [mapping('A2', 'custom.8'), mapping('A2', 'custom.9'), mapping('B24', 'employee.last_name', true)],
      form,
      separator: ' / ',
    }]]);
  });

  it('не заменяет черновик пустым набором при отсутствии совместимых привязок', async () => {
    listTemplates.mockResolvedValue([{ ...source, mappings: [mapping('A1', 'car.number', true)] }]);
    await open();
    await select();
    await control('replace').trigger('click');
    await compare();
    expect(listCustomFields).not.toHaveBeenCalled();
    expect(control('apply').attributes('disabled')).toBeDefined();
    expect(wrapper.emitted('apply')).toBeUndefined();
  });

  it('оставляет границы и разделитель черновика при некорректном диапазоне источника', async () => {
    listTemplates.mockResolvedValue([{ ...source, list_end_row: 1 }]);
    await open();
    await select();
    await compare();
    expect(summary()).toContainEqual(['Границы и разделитель', 'Оставить']);
    await control('apply').trigger('click');
    expect(wrapper.emitted('apply')[0][0]).toMatchObject({ form, separator: ' / ' });
  });

  it('не выбирает случайное дополнительное поле при неоднозначном названии', async () => {
    await open({
      fieldGroups: [{ fields: [{ path: 'custom.8', label: 'Работы' }, { path: 'custom.9', label: ' работы ' }] }],
    });
    await select();
    await compare();
    expect(summary()).toContainEqual(['Дополнительные поля без пары', '4']);
  });

  it('повторяет загрузку и не предлагает применить непроверенный источник после ошибки', async () => {
    listTemplateSources.mockRejectedValueOnce(new Error());
    listCustomFields.mockRejectedValueOnce(new Error());
    await open();
    await wrapper.get('[role="alert"] button').trigger('click');
    await flushPromises();
    await select();
    await compare();
    expect(wrapper.get('[role="alert"]').text()).toContain('Не удалось сверить');
    expect(wrapper.find('[data-testid="copy-apply"]').exists()).toBe(false);
    await compare();
    expect(control('apply').exists()).toBe(true);
    await wrapper.setProps({ separator: '|' });
    expect(wrapper.find('[data-testid="copy-apply"]').exists()).toBe(false);
    expect(wrapper.emitted('apply')).toBeUndefined();
  });
});
