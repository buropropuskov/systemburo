import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { apiRequest, apiRequestRaw } from '@/api/client';
import AttachmentTemplateEditor from '../AttachmentTemplateEditor.vue';
import TemplateBindingsPanel from '../TemplateBindingsPanel.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn(), apiRequestRaw: vi.fn() }));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }));

const json = (body, status = 200) => ({ status, ok: status === 200, json: async () => body });
const version = (id, active = true) => ({
  id, is_active: active, is_draft: !active, original_file_name: 'Работы.xlsx',
  list_start_row: 3, list_end_row: 5, max_list_rows: 3, items_max_list_rows: 2,
});
const binding = { cell_ref: 'B3', field_path: 'employee.last_name', is_list_field: true };
let wrapper;
const button = label => wrapper.findAll(label === 'Отмена' ? '.bar:not(.confirm) button' : 'button')
  .find(b => b.text().replace(/\s+/g, ' ') === label);
async function click(label) {
  const target = button(label);
  expect(target, label).toBeDefined();
  expect(target.element.disabled).toBe(false);
  await target.trigger('click');
  await flushPromises();
}
const viewer = () => wrapper.getComponent({ name: 'XlsxViewer' });
const panel = () => wrapper.getComponent(TemplateBindingsPanel);
afterEach(() => {
  wrapper?.unmount();
  vi.resetAllMocks();
});

async function open({ draft = false, attachment, refreshed, save, preview } = {}) {
  const calls = { reads: 0, writes: [], previews: 0 };
  apiRequest.mockImplementation(async (url, options = {}) => {
    if (url === '/attachments/9/template-fields') return json([]);
    if (url === '/attachments/9/templates') {
      if (++calls.reads === 1) return json(draft ? [version(12, false), version(11)] : [version(11)]);
      return refreshed ? refreshed(options) : json([version(draft ? 11 : 12)]);
    }
    if (url === '/attachments/9') return attachment ? attachment(options) : json({ id: 9, is_active: true });
    if (url === '/attachments/9/template/preview') {
      calls.previews++;
      return preview ? preview(options) : json({}, 404);
    }
    if (url === '/attachments/9/template/versions') {
      const config = JSON.parse(options.body.get('config'));
      calls.writes.push({ ...config, file: options.body.get('file')?.name });
      if (save) return save(options);
      if (config.source_id) return json({}, 404);
      return json({ ...version(13, false), ...config });
    }
    throw new Error('Неожиданный запрос ' + url);
  });
  apiRequestRaw.mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(16) });
  wrapper = mount(AttachmentTemplateEditor, {
    props: { show: true, uniqueAttachmentId: 9, attachmentType: 'people' },
    global: { stubs: {
      BaseModal: { template: '<section><h2>{{ $attrs.title }}</h2><slot name="header" /><slot /><slot name="actions" /></section>' },
      XlsxViewer: true, AppIcon: true, BaseDropdown: true, TemplateLinkLines: true,
    } },
  });
  await flushPromises();
  await vi.dynamicImportSettled();
  await flushPromises();
  viewer().vm.$emit('ready');
  if (draft) {
    await wrapper.get('button[aria-label="Версии"]').trigger('click');
    await click('Продолжить');
    viewer().vm.$emit('ready');
  }
  panel().vm.$emit('update:modelValue', [binding]);
  panel().vm.$emit('update:separator', ' / ');
  await nextTick();
  return calls;
}

async function replaceFile() {
  const data = Uint8Array.from([80, 75, 3, 4]);
  const file = new File([data], 'Замена.xlsx');
  Object.defineProperty(file, 'arrayBuffer', { value: async () => data.buffer });
  wrapper.vm.selectFile(file);
  await nextTick();
  await click('Открыть в редакторе');
}

describe('Удаление исходника Excel в другом окне', () => {
  it.each(['Сохранить и включить', 'Оставить черновиком', 'В черновик'])(
    'после отказа «%s» сохраняет привязки только с выбранным файлом в новый черновик',
    async action => {
      const draft = action === 'В черновик';
      const calls = await open({ draft });
      await click(draft ? 'Отмена' : 'Сохранить версию');
      await click(action);
      expect(wrapper.text()).toContain('Исходная версия удалена');
      expect(wrapper.emitted('close')).toBeUndefined();
      expect(wrapper.get('.status').attributes('title')).toContain('версия ' + (draft ? 11 : 12));
      expect(panel().props('modelValue')).toEqual([binding]);
      await click('Остаться');
      await click('Отмена');
      expect(button('В черновик')).toBeUndefined();
      await click('Остаться');
      expect(calls.writes).toHaveLength(1);
      expect(calls.writes[0].source_id).toBe(draft ? 12 : 11);
      await replaceFile();
      wrapper.vm.close();
      expect(wrapper.vm.dialog).toBe('');
      viewer().vm.$emit('ready');
      await nextTick();
      await click(draft ? 'Отмена' : 'Сохранить версию');
      expect(button('Сохранить и включить')).toBeUndefined();
      await click(draft ? 'В черновик' : 'Оставить черновиком');
      expect(calls.writes).toHaveLength(2);
      expect(calls.writes[1]).toMatchObject({
        source_id: 0, file: 'Замена.xlsx', activate: false, expected_active_id: draft ? 11 : 12,
        mappings: [binding], concat_separator: ' / ', list_start_row: 3, list_end_row: 5,
        max_list_rows: 3, items_max_list_rows: 2,
      });
      expect(!!wrapper.emitted('close')).toBe(draft);
      expect(wrapper.get('.status').attributes('title')).toBe('Черновик · действует версия ' + (draft ? 11 : 12));
    },
  );

  it('при ошибке просмотра и повреждённой замене возвращает исходный лист с правками', async () => {
    const calls = await open();
    const original = wrapper.vm.sheet;
    await click('Проверить бланк');
    expect(wrapper.text()).toContain('Исходная версия удалена');
    await replaceFile();
    viewer().vm.$emit('failed', 'Ошибка чтения');
    await nextTick();
    expect(wrapper.vm.sheet).toBe(original);
    expect(panel().props('separator')).toBe(' / ');
    expect(panel().props('modelValue')).toEqual([binding]);
    expect(button('Заменить').element.disabled).toBe(false);
    expect(button('Сохранить версию')).toBeUndefined();
    expect(calls.previews).toBe(1);
    expect(calls.writes).toEqual([]);
  });

  it.each(['архив', 'ошибка списка'])('не предполагает удаление при сбое сверки (%s)', async reason => {
    const attachment = vi.fn().mockResolvedValue(json({ id: 9, is_active: true }));
    const refreshed = vi.fn().mockResolvedValue(json([version(12)]));
    if (reason === 'архив') attachment.mockResolvedValueOnce(json({}, 404));
    else refreshed.mockResolvedValueOnce(json({}, 503));
    const calls = await open({ attachment, refreshed });
    await click('Сохранить версию');
    await click('Оставить черновиком');
    expect(wrapper.text()).not.toContain('Исходная версия удалена');
    expect(button('Сохранить версию')).toBeUndefined();
    expect(wrapper.get('.status').attributes('title')).not.toContain('11');
    await click('Повторить проверку');
    expect(wrapper.text()).toContain('Исходная версия удалена');
    expect(panel().props('separator')).toBe(' / ');
    expect(calls.writes).toHaveLength(1);
    expect(attachment).toHaveBeenCalledWith({ localServerErrors: true });
    expect(refreshed).toHaveBeenCalledWith({ localServerErrors: true });
  });

  it('обрабатывает сбой проверки и записи новой книги в редакторе без потери правок', async () => {
    const save = vi.fn().mockResolvedValueOnce(json({}, 404)).mockResolvedValue(json({}, 500));
    const preview = vi.fn().mockResolvedValue(json({}, 503));
    const calls = await open({ save, preview });
    await click('Сохранить версию');
    await click('Оставить черновиком');
    await replaceFile();
    viewer().vm.$emit('ready');
    await nextTick();
    await click('Проверить бланк');
    expect(preview.mock.calls[0][0].localServerErrors).toBe(true);
    await click('К настройкам');
    await click('Отмена');
    await click('В черновик');
    expect(save.mock.calls[1][0].localServerErrors).toBe(true);
    expect(calls.writes).toHaveLength(2);
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(panel().props('modelValue')).toEqual([binding]);
    expect(wrapper.vm.file.name).toBe('Замена.xlsx');
  });

  it('не сверяет исходник при запоздалом 404 после закрытия редактора', async () => {
    let finish;
    const attachment = vi.fn();
    const save = () => new Promise(resolve => { finish = resolve; });
    const calls = await open({ save, attachment });
    await click('Сохранить версию');
    await click('Оставить черновиком');
    wrapper.unmount();
    wrapper = null;
    finish(json({}, 404));
    await flushPromises();
    expect(attachment).not.toHaveBeenCalled();
    expect(calls.reads).toBe(1);
  });

  it('не объявляет исходник удалённым, если при сверке он есть в списке', async () => {
    const calls = await open({ refreshed: () => json([version(12), version(11, false)]) });
    await click('Проверить бланк');
    expect(wrapper.text()).not.toContain('Исходная версия удалена');
    expect(button('Сохранить версию').element.disabled).toBe(false);
    expect(wrapper.get('.status').attributes('title')).toContain('версия 12');
    expect(panel().props('modelValue')).toEqual([binding]);
    expect(calls.previews).toBe(1);
    expect(calls.writes).toEqual([]);
  });
});
