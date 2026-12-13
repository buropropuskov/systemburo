import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { listTemplateSources, listTemplates } from '@/api/attachment-templates';
import BaseDropdown from '@/components/ui/BaseDropdown.vue';
import TemplateBindingsPanel from '../TemplateBindingsPanel.vue';
import TemplateCopyDialog from '../TemplateCopyDialog.vue';

vi.mock('@/api/attachment-templates', () => ({
  listTemplateSources: vi.fn(),
  listTemplates: vi.fn(),
  listCustomFields: vi.fn(),
}));

const mapping = (cell_ref, field_path, is_list_field = false) => ({ cell_ref, field_path, is_list_field });
const phone = 'application.sender.phone';
const org = 'application.organization';
const groups = [
  { group: 'application', label: 'Заявка', fields: [
    { path: phone, label: 'Телефон отправителя' },
    { path: org, label: 'Организация' },
  ] },
  { group: 'car', label: 'Автомобиль', fields: [
    { path: 'car.car_number', label: 'Номер ТС', is_list: true },
  ] },
  { group: 'employee', label: 'Сотрудник', fields: [
    { path: 'employee.last_name', label: 'Фамилия', is_list: true },
  ] },
  { group: 'item', label: 'ТМЦ', fields: [
    { path: 'item.name', label: 'Наименование', is_list: true },
    { path: 'item.count', label: 'Количество', is_list: true },
  ] },
];
const form = { listStartRow: 30, listEndRow: 47, maxListRows: 18, itemsMaxListRows: 0 };
const item = mapping('B30', 'item.name', true);
const employee = mapping('B30', 'employee.last_name', true);
let wrapper;

afterEach(() => {
  wrapper?.unmount();
  vi.clearAllMocks();
});

function openPanel(modelValue, attachmentType = 'items') {
  wrapper = mount(TemplateBindingsPanel, {
    props: {
      modelValue, fieldGroups: groups, attachmentType, form: { ...form },
      'onUpdate:modelValue': value => wrapper.setProps({ modelValue: value }),
      'onUpdate:form': value => wrapper.setProps({ form: value }),
      onMode: mode => wrapper.setProps({ mode }),
    },
    global: { stubs: { BaseModal: true, BaseDropdown: true } },
  });
}

async function click(label) {
  const button = wrapper.findAll('button').find(b => b.text() === label);
  expect(button, label).toBeDefined();
  await button.trigger('click');
}

async function select(address) {
  wrapper.vm.onCellClick(address);
  await nextTick();
}

describe('Совместимость привязок сохранённых бланков', () => {
  it('показывает чужую привязку с подписью и адресом, не удаляя её из черновика', async () => {
    const foreign = mapping('I21', 'car.car_number', true);
    openPanel([foreign, item]);
    await click('Проверить привязки другого типа');
    expect(wrapper.props('mode')).toBe('all');
    expect(wrapper.text()).toContain('Поля другого типа вложения');
    expect(wrapper.get('[data-bind-ref="I21"]').text()).toContain('Номер ТС');
    expect(wrapper.get('[data-bind-ref="B30"]').text()).toContain('Наименование');
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  });

  it.each([
    ['items', item], ['people', employee], ['cars', mapping('B30', 'car.car_number', true)],
  ])('у %s свой список не вызывает предупреждение', (type, primary) => {
    openPanel([primary, mapping('A7', org)], type);
    expect(wrapper.text()).not.toContain('Проверить привязки другого типа');
  });

  it('различает общие поля внутри и снаружи списка, включая обе граничные строки', async () => {
    openPanel([item, ...['E29', 'F30', 'G47', 'H48'].map(cell => mapping(cell, org))]);
    const cells = () => wrapper.findAll('button[data-bind-ref]').map(button => button.attributes('data-bind-ref'));
    expect(cells()).toEqual(['E29', 'H48']);
    await click('ТМЦ');
    expect(cells()).toEqual(['B30', 'F30', 'G47']);
    for (const cell of ['F30', 'G47']) {
      await select(cell);
      expect(wrapper.text()).toContain('в каждой строке');
      expect(wrapper.text()).not.toContain('один раз');
    }
    for (const cell of ['E29', 'H48']) {
      await select(cell);
      expect(wrapper.text()).toContain('один раз');
      expect(wrapper.text()).not.toContain('в каждой строке');
    }
  });

  it('для ввоза ТМЦ — единственный список без отдельной настройки имущества', async () => {
    openPanel([item]);
    expect(wrapper.findAll('.tabs button').map(button => button.text())).toEqual(['Заявка', 'ТМЦ']);
    await click('ТМЦ');
    expect(wrapper.text()).toContain('Строки 30–47');
    expect(wrapper.text()).not.toContain('Укажите границы списка ТМЦ');
    await click('Изменить');
    expect(wrapper.text()).toContain('Строк до расширения');
    await wrapper.findAll('input[type="number"]')[1].setValue('50');
    await click('Применить');
    expect(wrapper.props('form')).toEqual({ ...form, listEndRow: 50, maxListRows: 21 });
  });

  it('позволяет сохранить прежний лимит 18 строк при расширении диапазона с 30–47 до 30–50', async () => {
    openPanel([item]);
    await click('ТМЦ');
    await click('Изменить');
    await wrapper.findAll('input[type="number"]')[1].setValue('50');
    wrapper.getComponent(BaseDropdown).vm.$emit('update:modelValue', 'custom');
    await nextTick();
    await wrapper.get('input[aria-label="Строк до расширения"]').setValue('18');
    await click('Применить');
    expect(wrapper.props('form')).toEqual({ ...form, listEndRow: 50, maxListRows: 18 });
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  });

  it('без отдельной таблицы ТМЦ не требует задавать ей строки и не меняет параметры', async () => {
    openPanel([employee], 'people');
    await click('ТМЦ');
    expect(wrapper.text()).toContain('добавьте первый столбец');
    expect(wrapper.text()).not.toContain('Укажите границы списка ТМЦ');
    expect(wrapper.find('input[type="number"]').exists()).toBe(false);
    expect(wrapper.emitted('update:form')).toBeUndefined();
  });

  it('берёт начало ТМЦ из верхней привязки, предупреждает до заполнения границ и сохраняет основной список', async () => {
    openPanel([employee, mapping('D56', 'item.count', true), mapping('B54', 'item.name', true)], 'people');
    expect(wrapper.text()).not.toContain('Проверить привязки другого типа');
    await click('ТМЦ');
    expect(wrapper.text()).toContain('Укажите границы списка ТМЦ');
    await click('Изменить');
    const inputs = wrapper.findAll('input[type="number"]');
    expect(inputs[0].element.value).toBe('54');
    await inputs[1].setValue('61');
    await click('Применить');
    expect(wrapper.props('form')).toEqual({ ...form, itemsMaxListRows: 8 });
    expect(wrapper.props('modelValue')[0]).toEqual(employee);
    expect(wrapper.text()).toContain('Строки 54–61');
    expect(wrapper.text()).not.toContain('Укажите границы списка ТМЦ');
  });

  it('меняет порядок полей в одной ячейке и в примере, сохраняя посторонние привязки на своих местах', async () => {
    const first = mapping('A43', phone);
    const second = mapping('A43', org);
    openPanel([first, item, second, mapping('D5', org)]);
    await select('A43');
    const names = () => wrapper.findAll('[data-bind-ref="A43"] .name').map(button => button.text());
    const example = () => wrapper.get('.example p').text();
    expect(names()).toEqual(['Телефон отправителя', 'Организация']);
    const [left, right] = example().split(', ');
    expect(left).toBeTruthy();
    expect(right).toBeTruthy();
    expect(left).not.toBe(right);
    await wrapper.get('[aria-label="Ниже · Телефон отправителя"]').trigger('click');
    expect(wrapper.props('modelValue')).toEqual([second, item, first, mapping('D5', org)]);
    expect(names()).toEqual(['Организация', 'Телефон отправителя']);
    expect(example()).toBe(right + ', ' + left);
    await select('B30');
    expect(wrapper.find('[aria-label^="Ниже"]').exists()).toBe(false);
    expect(wrapper.find('[aria-label^="Выше"]').exists()).toBe(false);
  });

  it('не объединяет разные ячейки одного столбца при переносе границы списка', async () => {
    const draft = [item, mapping('F30', org), mapping('F35', phone)];
    openPanel(draft);
    await click('ТМЦ');
    await click('Изменить');
    await wrapper.findAll('input[type="number"]')[0].setValue('31');
    await click('Применить');
    expect(wrapper.get('[role="alert"]').text()).toContain('столбце F');
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    expect(wrapper.emitted('update:form')).toBeUndefined();
    expect(wrapper.props('modelValue')).toEqual(draft);
  });

  it('повторно сверяет замену при изменении несохранённых привязок в редакторе', async () => {
    listTemplateSources.mockResolvedValue([
      { template_id: 7, unique_attachment_id: 9, attachment_name: 'Бланк', mappings_count: 1 },
    ]);
    listTemplates.mockResolvedValue([{
      id: 7, mappings: [item], list_start_row: 30, list_end_row: 47, max_list_rows: 18,
    }]);
    wrapper = mount(TemplateCopyDialog, {
      props: {
        uniqueAttachmentId: 9, currentId: 3, attachmentType: 'items', mappings: [mapping('A5', org)],
        fieldGroups: groups, form: { ...form }, separator: ', ',
      },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();
    wrapper.getComponent(BaseDropdown).vm.$emit('update:modelValue', 7);
    await nextTick();
    const compare = async () => {
      await wrapper.get('[data-testid="copy-compare"]').trigger('click');
      await flushPromises();
      return wrapper.get('[data-testid="copy-preview"] dd').text();
    };
    await wrapper.get('[data-testid="copy-replace"]').trigger('click');
    expect(await compare()).toBe('1');
    const changed = [mapping('A5', org), mapping('D5', phone)];
    await wrapper.setProps({ mappings: changed });
    expect(wrapper.find('[data-testid="copy-apply"]').exists()).toBe(false);
    expect(wrapper.emitted('apply')).toBeUndefined();
    expect(await compare()).toBe('2');
    await wrapper.get('[data-testid="copy-apply"]').trigger('click');
    expect(wrapper.emitted('apply')[0][0].mappings).toEqual([item]);
    expect(wrapper.props('mappings')).toEqual(changed);
  });
});
