import { afterEach, describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import TemplateVersionsPanel from '../TemplateVersionsPanel.vue';

const draft = {
  id: 17, is_draft: true, is_active: false, original_file_name: 'Новый.xlsx',
  created_at: '2026-12-12T21:15:00Z', mappings: [{ cell_ref: 'A1' }],
};
const active = {
  id: 12, is_draft: false, is_active: true, original_file_name: 'Рабочий.xlsx',
  created_at: '2026-12-12T10:00:00Z', mappings: [{ cell_ref: 'B1' }, { cell_ref: 'B2' }],
};
const previous = {
  id: 4, is_draft: false, is_active: false, original_file_name: 'Первый.xlsx',
  created_at: '2026-12-01T10:00:00Z',
};

let wrapper;
function show(props = {}) {
  wrapper = mount(TemplateVersionsPanel, {
    props: { templates: [draft, active, previous], enabled: true, currentId: draft.id, ...props },
    global: { stubs: { teleport: true } },
  });
}
afterEach(() => wrapper?.unmount());

const row = item => wrapper.get(`article[aria-label="Версия ${item.id}"]`);
const dialog = () => wrapper.get('[role="dialog"]');
const button = (parent, label) => parent.findAll('button').find(node => node.text() === label);

describe('TemplateVersionsPanel', () => {
  it('отделяет открытый файл от действующего и показывает московскую дату и число привязок', () => {
    show();
    expect(wrapper.text()).toContain('Новый.xlsx');
    expect(row(draft).attributes('aria-current')).toBe('true');
    expect(row(draft).text()).toContain('Черновик');
    expect(row(draft).text()).toContain('13.12.2026 · 1 привязка');
    expect(row(active).text()).toContain('Действует');
    expect(row(active).text()).toContain('2 привязки');
    expect(row(previous).text()).toContain('Предыдущая');
    expect(row(previous).text()).toContain('0 привязок');
    expect(button(row(active), 'Удалить')).toBeUndefined();
    expect(button(row(active), 'Вернуть')).toBeUndefined();
    expect(button(row(active), 'Включить')).toBeUndefined();
  });

  it('открывает и скачивает выбранный файл без смены действующей версии', async () => {
    show();
    await button(row(draft), 'Продолжить').trigger('click');
    await button(row(previous), 'Открыть').trigger('click');
    await button(row(active), 'Скачать').trigger('click');
    expect(wrapper.emitted('open')).toEqual([[draft], [previous]]);
    expect(wrapper.emitted('download')).toEqual([[active]]);
    expect(wrapper.emitted('activate')).toBeUndefined();
  });

  it.each([[previous, 'Вернуть'], [draft, 'Включить']])(
    'сравнивает версии и включает выбранную только после подтверждения (%s)',
    async (item, action) => {
      show();
      await button(row(item), action).trigger('click');
      expect(wrapper.emitted('activate')).toBeUndefined();
      expect(dialog().get('dl').text()).toContain('Версия 12 · 2 привязки');
      expect(dialog().get('dl').text()).toContain(`Версия ${item.id} ·`);
      await button(dialog(), 'Отмена').trigger('click');
      expect(wrapper.emitted('activate')).toBeUndefined();
      await button(row(item), action).trigger('click');
      await button(dialog(), `Включить версию ${item.id}`).trigger('click');
      expect(wrapper.emitted('activate')).toEqual([[item]]);
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    },
  );

  it.each([[draft, 'Удалить черновик'], [previous, 'Удалить версию']])(
    'удаляет только подтверждённую неактивную версию (%s)',
    async (item, label) => {
      show();
      await button(row(item), 'Удалить').trigger('click');
      expect(dialog().text()).toContain('Сейчас используется версия 12');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await nextTick();
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      expect(wrapper.emitted('delete')).toBeUndefined();
      await button(row(item), 'Удалить').trigger('click');
      await button(dialog(), label).trigger('click');
      expect(wrapper.emitted('delete')).toEqual([[item]]);
    },
  );

  it('сбрасывает подтверждение, если выбранный шаблон стал действующим', async () => {
    show();
    await button(row(previous), 'Удалить').trigger('click');
    await wrapper.setProps({ templates: [draft, { ...previous, is_active: true }] });
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(button(row(previous), 'Удалить')).toBeUndefined();
    expect(wrapper.emitted('delete')).toBeUndefined();
  });

  it('показывает отключённую генерацию и блокирует повторные действия на время запроса', async () => {
    show({ templates: [previous], enabled: false });
    await button(row(previous), 'Включить').trigger('click');
    expect(dialog().text()).toContain('Генерация выключена');
    await wrapper.setProps({ busy: true });
    expect(row(previous).findAll('button').every(node => node.element.disabled)).toBe(true);
    expect(button(dialog(), 'Включить версию 4').element.disabled).toBe(true);
    await button(dialog(), 'Отмена').trigger('click');
    expect(wrapper.emitted('activate')).toBeUndefined();
  });
});
