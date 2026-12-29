import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { apiRequest, apiRequestRaw } from '@/api/client';
import AttachmentTemplateEditor from '../AttachmentTemplateEditor.vue';
import TemplateBindingsPanel from '../TemplateBindingsPanel.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn(), apiRequestRaw: vi.fn() }));
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify: vi.fn() }) }));

const version = (id, active, draft = false) => ({
  id, is_active: active, is_draft: draft, original_file_name: 'Бланк.xlsx',
  created_at: '2026-02-23T09:00:00Z', list_start_row: 3, list_end_row: 5, max_list_rows: 3,
  concat_separator: ', ', mappings: [{ cell_ref: 'B3', field_path: 'employee.last_name', is_list_field: true }],
});
const json = (body, status = 200) => ({ status, ok: status === 200, json: async () => body });
const conflict = () => json({ message: 'Рабочая версия бланка изменилась' }, 409);

let wrapper;
let host;
afterEach(() => {
  wrapper?.unmount();
  host?.remove();
  vi.resetAllMocks();
});

// Другое окно включило версию 12, пока здесь открыто подтверждение для версии 11.
async function open({ refreshFails = false, disconnected = false } = {}) {
  const calls = { reads: 0, disable: [], save: [] };
  apiRequest.mockImplementation(async (url, options = {}) => {
    if (url === '/attachments/9/template-fields') return json([]);
    if (url === '/attachments/9/templates') {
      calls.reads++;
      if (calls.reads === 1) return json([version(12, false, true), version(11, true)]);
      if (refreshFails && calls.reads === 2) {
        calls.localErrors = options.localServerErrors;
        return json({ message: 'Список недоступен' }, 500);
      }
      const versions = [version(12, true), version(11, false)];
      if (calls.save.some(v => !v.activate)) versions.unshift(version(13, false, true));
      return json(versions);
    }
    if (options.method === 'PUT' && url.startsWith('/attachments/9/template/deactivate?')) {
      calls.disable.push(url.split('?')[1]);
      return calls.disable.length === 1 ? conflict() : json('Отключено');
    }
    if (options.method === 'POST' && url === '/attachments/9/template/versions') {
      const config = JSON.parse(options.body.get('config'));
      calls.save.push(config);
      if (disconnected) throw new TypeError('Failed to fetch');
      if (config.activate) return conflict();
      return json({ ...version(13, false, true), concat_separator: config.concat_separator });
    }
    throw new Error('Неожиданный запрос ' + url);
  });
  apiRequestRaw.mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(16) });
  host = document.body.appendChild(document.createElement('div'));
  wrapper = mount(AttachmentTemplateEditor, {
    attachTo: host,
    props: { show: true, uniqueAttachmentId: 9, attachmentType: 'people' },
    global: { stubs: {
      BaseModal: { template: '<section><slot name="header" /><slot /><slot name="actions" /></section>' },
      XlsxViewer: true, AppIcon: true, BaseDropdown: true, TemplateLinkLines: true,
    } },
  });
  await flushPromises();
  await vi.dynamicImportSettled();
  await flushPromises();
  wrapper.getComponent({ name: 'XlsxViewer' }).vm.$emit('ready');
  await nextTick();
  expect(wrapper.get('.status').attributes('title')).toBe('Действует версия 11');
  return calls;
}

const button = label => wrapper.findAll('button').find(b => b.text().replace(/\s+/g, ' ') === label);
const generation = () => wrapper.get('input[aria-label="Генерация бланка"]');
async function askToDisable() {
  const toggle = generation();
  expect(toggle.element.checked).toBe(true);
  toggle.element.click();
  await nextTick();
}
async function click(label) {
  const target = button(label);
  expect(target, label).toBeDefined();
  expect(target.element.disabled).toBe(false);
  await target.trigger('click');
  await flushPromises();
}
async function editAndActivate() {
  wrapper.getComponent(TemplateBindingsPanel).vm.$emit('update:separator', ' / ');
  await nextTick();
  await click('Сохранить версию');
  await click('Сохранить и включить');
}

describe('Смена действующей версии Excel-бланка из другого окна', () => {
  it('после отказа отключить 11 требует нового подтверждения для 12', async () => {
    const calls = await open();
    await askToDisable();
    await click('Отключить');
    expect(calls.disable).toEqual(['expected_active_id=11']);
    expect(calls.reads).toBe(2);
    expect(button('Отключить')).toBeUndefined();
    await askToDisable();
    expect(calls.disable).toHaveLength(1);
    await click('Отключить');
    expect(calls.disable).toEqual(['expected_active_id=11', 'expected_active_id=12']);
  });

  it('после 409 сохраняет правку исходника 11 в черновике и показывает действующую 12', async () => {
    const calls = await open();
    await editAndActivate();
    expect(calls.save).toEqual([expect.objectContaining({
      source_id: 11, expected_active_id: 11, activate: true, concat_separator: ' / ',
    })]);
    expect(calls.reads).toBe(2);
    expect(button('Сохранить и включить')).toBeUndefined();
    expect(wrapper.getComponent(TemplateBindingsPanel).props('separator')).toBe(' / ');
    expect(apiRequestRaw).toHaveBeenCalledTimes(1);
    await click('Сохранить версию');
    await click('Оставить черновиком');
    expect(calls.save).toHaveLength(2);
    expect(calls.save[1]).toEqual({ ...calls.save[0], activate: false, expected_active_id: 12 });
    expect(wrapper.get('.status').attributes('title')).toBe('Черновик · действует версия 12');
    await wrapper.get('button[aria-label="Версии"]').trigger('click');
    expect(wrapper.get('[aria-label="Версия 12"] .versions__badge').text()).toBe('Действует');
    expect(wrapper.get('[aria-label="Версия 11"] .versions__badge').text()).toBe('Предыдущая');
  });

  it('при сбое сверки после 409 не выдаёт 11 за действующую и оставляет доступным черновик', async () => {
    const calls = await open({ refreshFails: true });
    await editAndActivate();
    expect(calls.reads).toBe(2);
    expect(calls.localErrors).toBe(true);
    expect(wrapper.get('.status').attributes('title')).toBe('Обновите версии');
    await click('Сохранить версию');
    expect(button('Сохранить и включить').element.disabled).toBe(true);
    await click('Оставить черновиком');
    expect(calls.save).toHaveLength(2);
    expect(calls.save[1]).toMatchObject({ activate: false, source_id: 11, concat_separator: ' / ' });
    await wrapper.get('button[aria-label="Версии"]').trigger('click');
    await flushPromises();
    expect(calls.reads).toBe(3);
    expect(wrapper.get('[aria-label="Версия 12"] .versions__badge').text()).toBe('Действует');
  });

  it('обновляет признак открытого черновика, если его включили в соседнем окне', async () => {
    const calls = await open();
    await wrapper.get('button[aria-label="Версии"]').trigger('click');
    await click('Продолжить');
    wrapper.getComponent({ name: 'XlsxViewer' }).vm.$emit('ready');
    await nextTick();
    expect(wrapper.get('.status').attributes('title')).toBe('Черновик · действует версия 11');
    await askToDisable();
    await click('Отключить');
    expect(calls.disable).toEqual(['expected_active_id=11']);
    expect(wrapper.get('.status').attributes('title')).toBe('Действует версия 12');
    expect(apiRequestRaw).toHaveBeenCalledTimes(2);
  });

  it('при потере связи во время записи не предполагает конфликт и не повторяет запрос', async () => {
    const calls = await open({ disconnected: true });
    await editAndActivate();
    expect(calls.save).toHaveLength(1);
    expect(calls.reads).toBe(1);
    expect(wrapper.getComponent(TemplateBindingsPanel).props('separator')).toBe(' / ');
  });
});
