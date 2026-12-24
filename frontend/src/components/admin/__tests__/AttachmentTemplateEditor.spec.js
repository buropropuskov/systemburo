import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { apiRequest } from '@/api/client';
import {
  listTemplates, getTemplateFields, getTemplateFileByID, setActiveTemplate,
  deactivateAllTemplates, deleteTemplateByID, saveBlobAs,
} from '@/api/attachment-templates';
import AttachmentTemplateEditor from '../AttachmentTemplateEditor.vue';
import TemplateBindingsPanel from '../TemplateBindingsPanel.vue';
import TemplateCopyDialog from '../TemplateCopyDialog.vue';
import TemplateReviewPanel from '../TemplateReviewPanel.vue';
import TemplateVersionsPanel from '../TemplateVersionsPanel.vue';

// Проверяем реальные запросы templateVersions, включая поля multipart, без сети.
vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/api/attachment-templates', () => ({
  listTemplates: vi.fn(), getTemplateFields: vi.fn(), getTemplateFileByID: vi.fn(),
  setActiveTemplate: vi.fn(), deactivateAllTemplates: vi.fn(), deleteTemplateByID: vi.fn(),
  saveBlobAs: vi.fn(), listTemplateSources: vi.fn(), listCustomFields: vi.fn(),
}));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }));

const person = { cell_ref: 'B30', field_path: 'employee.last_name', is_list_field: true };
const item = { cell_ref: 'B54', field_path: 'item.name', is_list_field: true };
const org = { cell_ref: 'A5', field_path: 'application.organization', is_list_field: false };
const fields = [
  { group: 'employee', label: 'Сотрудник', fields: [{ path: person.field_path, label: 'Фамилия', is_list: true }] },
  { group: 'item', label: 'ТМЦ', fields: [{ path: item.field_path, label: 'Наименование', is_list: true }] },
  { group: 'application', label: 'Заявка', fields: [{ path: org.field_path, label: 'Организация' }] },
];
function version(id, overrides = {}) {
  return {
    id, is_active: id === 3, is_draft: id !== 3, original_file_name: 'Форма.xlsx',
    list_start_row: 30, list_end_row: 47, max_list_rows: 18, concat_separator: ', ',
    items_max_list_rows: 0, mappings: [{ ...person, id: 21, template_id: id }],
    ...overrides,
  };
}
const original = new ArrayBuffer(16);
const example = new ArrayBuffer(32);
const json = (body, ok = true) => ({ ok, json: async () => body });
const sample = (buffer = example) => ({
  ok: true, headers: { get: () => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  arrayBuffer: async () => buffer,
});
const workbook = (name = 'Новая.xlsx', bytes = [80, 75, 3, 4]) => {
  const data = Uint8Array.from(bytes);
  const file = new File([data], name);
  Object.defineProperty(file, 'arrayBuffer', { value: async () => data.buffer });
  return file;
};

let wrapper;
async function open({ attached = false } = {}) {
  wrapper = mount(AttachmentTemplateEditor, {
    attachTo: attached ? document.body : undefined,
    props: { show: false, uniqueAttachmentId: 9, attachmentType: 'people', attachmentName: 'Проведение работ' },
    global: {
      stubs: {
        BaseModal: {
          props: ['show'],
          template: '<section v-if="show"><slot name="header" /><slot /><slot name="actions" /></section>',
        },
        XlsxViewer: true, TemplateLinkLines: true, AppIcon: true,
        TemplateCopyDialog: true, TemplateVersionsPanel: true, BaseDropdown: true,
      },
    },
  });
  await wrapper.setProps({ show: true });
  await flushPromises();
  if (wrapper.findComponent({ name: 'XlsxViewer' }).exists()) {
    viewer().vm.$emit('ready');
    await nextTick();
  }
}

function request(index = 0, operation = 'versions') {
  const [url, options] = apiRequest.mock.calls[index];
  expect(url).toBe('/attachments/9/template/' + operation);
  expect(options.method).toBe('POST');
  expect(options.body).toBeInstanceOf(FormData);
  return { body: options.body, config: JSON.parse(options.body.get('config')) };
}

const bindings = () => wrapper.getComponent(TemplateBindingsPanel);
const history = () => wrapper.getComponent(TemplateVersionsPanel);
const copy = () => wrapper.getComponent(TemplateCopyDialog);
const review = () => wrapper.getComponent(TemplateReviewPanel);
const viewer = () => wrapper.getComponent({ name: 'XlsxViewer' });
async function click(label) {
  const button = wrapper.findAll('button').find(b => b.text().replace(/\s+/g, ' ') === label);
  expect(button, label).toBeDefined();
  await button.trigger('click');
}

async function startCopy() {
  await wrapper.get('[aria-label="Действия с бланком"]').trigger('click');
  await click('Скопировать привязки');
}

async function changeDraft() {
  bindings().vm.$emit('update:modelValue', [org, person, item]);
  bindings().vm.$emit('update:form', { listStartRow: 30, listEndRow: 50, maxListRows: 18, itemsMaxListRows: 8 });
  bindings().vm.$emit('update:separator', ' / ');
  await nextTick();
}

describe('Редактор версий Excel-бланка', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    listTemplates.mockResolvedValue([version(5), version(3)]);
    getTemplateFields.mockResolvedValue(fields);
    getTemplateFileByID.mockResolvedValue(original);
  });
  afterEach(() => wrapper?.unmount());

  it('ждёт файл после списка версий и не показывает пустой бланк до готовности листа', async () => {
    let finish;
    getTemplateFileByID.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await open();
    expect(wrapper.get('[role="status"]').text()).toContain('Загрузка бланка');
    expect(wrapper.text()).not.toContain('Добавьте бланк');
    expect(wrapper.text()).not.toContain('Выбрать файл');
    finish(original);
    await flushPromises();
    expect(wrapper.find('[role="status"]').exists()).toBe(true);
    expect(viewer().props('fileBuffer')).toBe(original);
    viewer().vm.$emit('ready');
    await nextTick();
    expect(wrapper.find('.load-frame').exists()).toBe(false);
    expect(wrapper.get('.booktop .lk-button').text()).toBe('Проверить бланк');
    expect(wrapper.get('.bar').text()).toContain('Сохранить версию');
  });

  it('игнорирует запоздавший файл после смены вложения', async () => {
    let finish;
    getTemplateFileByID.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await open();
    await wrapper.setProps({ uniqueAttachmentId: 10 });
    await flushPromises();
    viewer().vm.$emit('ready');
    finish(example);
    await flushPromises();
    expect(viewer().props('fileBuffer')).toBe(original);
    expect(wrapper.find('.load-frame').exists()).toBe(false);
  });

  it('показывает ошибку пустого ответа и разрешает повторное открытие', async () => {
    getTemplateFileByID.mockResolvedValueOnce(new ArrayBuffer(0));
    await open();
    expect(wrapper.get('[role="alert"]').text()).toContain('Не удалось открыть файл');
    expect(wrapper.text()).not.toContain('Добавьте бланк');
    await click('Повторить');
    await flushPromises();
    viewer().vm.$emit('ready');
    await nextTick();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.find('.load-frame').exists()).toBe(false);
  });

  it('закрывает меню вне кнопки, по переходу фокуса и при закрытии верхнего слоя', async () => {
    await open({ attached: true });
    const dots = wrapper.get('.dots');
    for (const selector of ['.heading h2', '.booktop b', '.binding-panel', '.bar']) {
      await dots.trigger('click');
      expect(wrapper.find('.pop').exists()).toBe(true);
      await wrapper.get('.pop button').trigger('pointerdown');
      expect(wrapper.find('.pop').exists()).toBe(true);
      await wrapper.get(selector).trigger('pointerdown');
      expect(wrapper.find('.pop').exists()).toBe(false);
    }
    await dots.trigger('click');
    await wrapper.get('[aria-label="Версии"]').trigger('focusin');
    expect(wrapper.find('.pop').exists()).toBe(false);
    await dots.trigger('click');
    wrapper.vm.close();
    await nextTick();
    expect(document.activeElement).toBe(dots.element);
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('выбирает действующую версию, учитывает старый диапазон ТМЦ и пустой разделитель', async () => {
    listTemplates.mockResolvedValue([version(5), version(3, {
      items_list_start_row: 54, items_list_end_row: 61, mappings: [person, item], concat_separator: '',
    })]);
    await open();
    expect(listTemplates).toHaveBeenCalledWith(9);
    expect(getTemplateFields).toHaveBeenCalledWith(9);
    expect(getTemplateFileByID).toHaveBeenCalledWith(9, 3);
    expect(bindings().props('form')).toEqual({ listStartRow: 30, listEndRow: 47, maxListRows: 18, itemsMaxListRows: 8 });
    expect(bindings().props('separator')).toBe('');
    expect(bindings().props('modelValue')).toEqual([person, item]);
    expect(viewer().props('fileBuffer')).toBe(original);
    expect(wrapper.vm.dirty).toBe(false);
  });

  it('открывает список версий без автоматического включения и не скачивает неактивный файл до выбора', async () => {
    listTemplates.mockResolvedValue([version(5)]);
    await open();
    expect(history().props('templates')).toEqual([version(5)]);
    expect(getTemplateFileByID).not.toHaveBeenCalled();
    history().vm.$emit('open', version(5));
    await flushPromises();
    expect(getTemplateFileByID).toHaveBeenCalledWith(9, 5);
    expect(wrapper.vm.activeId).toBe(0);
    expect(setActiveTemplate).not.toHaveBeenCalled();
  });

  it('после отказа загрузки предлагает повторить и не подменяет ошибку пустым бланком', async () => {
    listTemplates.mockResolvedValueOnce({ message: 'Отказано' });
    await open();
    expect(wrapper.get('[role="alert"]').text()).toContain('Не удалось загрузить');
    expect(getTemplateFileByID).not.toHaveBeenCalled();
    await click('Повторить');
    await flushPromises();
    expect(getTemplateFileByID).toHaveBeenCalledWith(9, 3);
    expect(wrapper.vm.loadError).toBe('');
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('передаёт в перенос несохранённые данные, отменяет и применяет только к черновику', async () => {
    await open();
    await changeDraft();
    await startCopy();
    expect(copy().props('mappings')).toEqual([org, person, item]);
    expect(copy().props('currentId')).toBe(3);
    expect(copy().props('form').itemsMaxListRows).toBe(8);
    expect(copy().props('separator')).toBe(' / ');
    copy().vm.$emit('close');
    await nextTick();
    expect(bindings().props('modelValue')).toEqual([org, person, item]);
    viewer().vm.$emit('cell-click', 'A5');
    bindings().vm.$emit('highlight', { start: 30, end: 50 });
    await nextTick();
    expect(viewer().props('selectedCell')).toBe('A5');
    await startCopy();
    const copied = {
      mappings: [person, org],
      form: { listStartRow: 30, listEndRow: 40, maxListRows: 11, itemsMaxListRows: 0 },
      separator: '\n',
    };
    copy().vm.$emit('apply', copied);
    await nextTick();
    expect(viewer().props('selectedCell')).toBe('');
    expect(viewer().props('highlight')).toBeNull();
    expect(bindings().props('modelValue')).toEqual(copied.mappings);
    expect(bindings().props('form')).toEqual(copied.form);
    expect(bindings().props('separator')).toBe('\n');
    expect(wrapper.vm.dirty).toBe(true);
    expect(listTemplates).toHaveBeenCalledTimes(1);
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('сохраняет параметры и привязки новой версией без передачи исходного файла и без смены активной версии', async () => {
    await open();
    await changeDraft();
    const saved = version(6, {
      list_end_row: 50, items_max_list_rows: 8, mappings: [org, person, item], concat_separator: ' / ',
    });
    apiRequest.mockResolvedValueOnce(json(saved));
    await click('Сохранить версию');
    expect(apiRequest).not.toHaveBeenCalled();
    await click('Оставить черновиком');
    await flushPromises();

    const { config, body } = request();
    expect(config).toEqual({
      source_id: 3, expected_active_id: 3, activate: false,
      list_start_row: 30, list_end_row: 50, max_list_rows: 18, items_max_list_rows: 8,
      concat_separator: ' / ', mappings: [org, person, item],
    });
    expect(body.has('file')).toBe(false);
    expect(body.has('long')).toBe(false);
    expect(getTemplateFileByID).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.current.id).toBe(6);
    expect(wrapper.vm.activeId).toBe(3);
    expect(wrapper.vm.dirty).toBe(false);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ bold: 'Черновик сохранён' }));

    // При повторном входе рабочий бланк остаётся прежним. Черновик доступен из истории.
    listTemplates.mockResolvedValue([saved, version(5), version(3)]);
    await wrapper.setProps({ show: false });
    await wrapper.setProps({ show: true });
    await flushPromises();
    expect(wrapper.vm.current.id).toBe(3);
    expect(listTemplates).toHaveBeenCalledTimes(2);
    await wrapper.get('button[aria-label="Версии"]').trigger('click');
    history().vm.$emit('open', history().props('templates').find(t => t.id === 6));
    await flushPromises();
    expect(getTemplateFileByID).toHaveBeenLastCalledWith(9, 6);
    expect(bindings().props('form')).toEqual({ listStartRow: 30, listEndRow: 50, maxListRows: 18, itemsMaxListRows: 8 });
    expect(bindings().props('modelValue')).toEqual([org, person, item]);
    expect(bindings().props('separator')).toBe(' / ');
    expect(setActiveTemplate).not.toHaveBeenCalled();
  });

  it('при включении версии на основе черновика различает источник и ожидаемую действующую версию', async () => {
    await open();
    await wrapper.get('button[aria-label="Версии"]').trigger('click');
    history().vm.$emit('open', version(5));
    await flushPromises();
    viewer().vm.$emit('ready');
    bindings().vm.$emit('update:separator', '');
    await nextTick();
    const saved = version(8, { is_active: true, is_draft: false, concat_separator: '' });
    apiRequest.mockResolvedValueOnce(json(saved));
    await click('Сохранить версию');
    await click('Сохранить и включить');
    await flushPromises();
    expect(request().config).toEqual(expect.objectContaining({
      source_id: 5, expected_active_id: 3, activate: true, concat_separator: '', mappings: [person],
    }));
    expect(wrapper.vm.templates.filter(t => t.is_active).map(t => t.id)).toEqual([8]);
    expect(wrapper.vm.current.id).toBe(8);
    expect(wrapper.vm.dirty).toBe(false);
    expect(setActiveTemplate).not.toHaveBeenCalled();
  });

  it.each([
    [false, 'Некорректный диапазон строк'],
    [true, 'Действующая версия изменилась'],
  ])('при отказе сохранения (включение %s) оставляет правки и разрешает повторить', async (activate, reason) => {
    await open();
    await changeDraft();
    await click(activate ? 'Сохранить версию' : 'Отмена');
    expect(wrapper.vm.dialog).toBe(activate ? 'save' : 'leave');
    const confirm = activate ? 'Сохранить и включить' : 'В черновик';
    apiRequest.mockResolvedValueOnce(json({ message: reason }, false));
    await click(confirm);
    await flushPromises();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(wrapper.vm.current.id).toBe(3);
    expect(wrapper.vm.activeId).toBe(3);
    expect(wrapper.vm.dirty).toBe(true);
    expect(wrapper.vm.busy).toBe(false);
    expect(wrapper.vm.form.itemsMaxListRows).toBe(8);
    expect(wrapper.vm.mappings).toEqual([org, person, item]);
    expect(notify).toHaveBeenCalledWith({ type: 'error', bold: reason });
    apiRequest.mockResolvedValueOnce(json(version(7, { is_active: activate, is_draft: !activate })));
    await click(confirm);
    await flushPromises();
    expect(request(1).config).toEqual(request().config);
    expect(wrapper.emitted('close')?.length || 0).toBe(activate ? 0 : 1);
  });

  it('ответ без id не подменяет версию и не сбрасывает признак несохранённых изменений', async () => {
    await open();
    await changeDraft();
    apiRequest.mockResolvedValueOnce(json({}));
    await wrapper.vm.save(false);
    expect(wrapper.vm.current.id).toBe(3);
    expect(wrapper.vm.dirty).toBe(true);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  it.each([true, false])('заменяет файл только после подтверждения, перенос настроек — %s', async (reuse) => {
    await open();
    await changeDraft();
    const file = workbook();
    wrapper.vm.selectFile(file);
    await nextTick();
    expect(wrapper.vm.dialog).toBe('upload');
    expect(wrapper.vm.sheet).toBe(original);
    await wrapper.get('.details input[type="checkbox"]').setValue(reuse);
    await click('Открыть в редакторе');
    await flushPromises();
    expect(wrapper.vm.dirty).toBe(true);
    expect(wrapper.vm.activeId).toBe(3);
    expect(wrapper.vm.current).toBeNull();
    expect(apiRequest).not.toHaveBeenCalled();
    apiRequest.mockResolvedValueOnce(json(version(7)));
    await wrapper.vm.save(false);
    const { config, body } = request();
    expect(body.get('file').name).toBe('Новая.xlsx');
    expect(config).toEqual({
      source_id: 0, expected_active_id: 3, activate: false,
      list_start_row: reuse ? 30 : 0, list_end_row: reuse ? 50 : 0,
      max_list_rows: reuse ? 18 : 0, items_max_list_rows: reuse ? 8 : 0,
      concat_separator: reuse ? ' / ' : ', ', mappings: reuse ? [org, person, item] : [],
    });
  });

  it('отмена замены и неверный файл сохраняют бланк с несохранёнными правками', async () => {
    await open();
    await changeDraft();
    wrapper.vm.selectFile(workbook());
    wrapper.vm.close();
    expect(wrapper.vm.dialog).toBe('');
    wrapper.vm.selectFile(workbook('Данные.xlsx', [0, 0, 0]));
    wrapper.vm.applyFile();
    await flushPromises();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(wrapper.vm.current.id).toBe(3);
    expect(wrapper.vm.sheet).toBe(original);
    expect(wrapper.vm.mappings).toEqual([org, person, item]);
    expect(wrapper.vm.file).toBeNull();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('строит короткий и длинный примеры из черновика и скачивает результат без сохранения версии', async () => {
    await open();
    await changeDraft();
    const longer = new ArrayBuffer(72);
    apiRequest.mockResolvedValueOnce(sample()).mockResolvedValueOnce(sample(longer));
    await click('Проверить бланк');
    await flushPromises();
    const short = request(0, 'preview');
    expect(short.body.get('long')).toBe('false');
    expect(short.config).toEqual(expect.objectContaining({
      activate: false, mappings: [org, person, item], items_max_list_rows: 8, concat_separator: ' / ',
    }));
    expect(review().props('result')).toEqual(expect.objectContaining({ count: 3, items_count: 2 }));
    expect(viewer().props('fileBuffer')).toBe(example);
    await review().get('button[aria-label="Длинный список"]').trigger('click');
    await flushPromises();
    const full = request(1, 'preview');
    expect(full.body.get('long')).toBe('true');
    expect(full.config).toEqual(short.config);
    expect(review().props('result')).toEqual(expect.objectContaining({ count: 71, items_count: 10 }));
    expect(viewer().props('fileBuffer')).toBe(longer);
    expect(viewer().props('readOnly')).toBe(true);
    review().vm.$emit('download');
    expect(saveBlobAs.mock.calls[0][0].size).toBe(longer.byteLength);
    wrapper.vm.edit();
    await nextTick();
    expect(viewer().props('fileBuffer')).toBe(original);
    expect(bindings().props('modelValue')).toEqual([org, person, item]);
    expect(wrapper.vm.dirty).toBe(true);
    expect(wrapper.vm.activeId).toBe(3);
    expect(apiRequest).toHaveBeenCalledTimes(2);
  });

  it('не показывает старый образец после отказа проверки и возвращает черновик без потерь', async () => {
    await open();
    await changeDraft();
    apiRequest.mockResolvedValueOnce(sample()).mockResolvedValueOnce(json({ message: 'Проверьте границы' }, false));
    wrapper.vm.review(false);
    await flushPromises();
    wrapper.vm.review(true);
    await flushPromises();
    expect(review().props('error')).toBe('Проверьте границы');
    expect(wrapper.vm.sample).toBeNull();
    expect(review().text()).not.toContain('Скачать пример');
    review().vm.$emit('edit');
    await nextTick();
    expect(bindings().props('separator')).toBe(' / ');
    expect(viewer().props('fileBuffer')).toBe(original);
    expect(wrapper.vm.dirty).toBe(true);
  });

  it('не включает версию при ошибке просмотра, но позволяет сохранить черновик', async () => {
    await open();
    apiRequest.mockResolvedValueOnce({ ok: true, headers: { get: () => 'application/json' } });
    await click('Проверить бланк');
    await flushPromises();
    expect(review().props('error')).toContain('Не удалось получить пример бланка');
    await click('Сохранить версию');
    const activate = wrapper.get('.confirm .lk-button--primary');
    expect(activate.element.disabled).toBe(true);
    await activate.trigger('click');
    expect(apiRequest).toHaveBeenCalledTimes(1);
    apiRequest.mockResolvedValueOnce(json(version(7)));
    await click('Оставить черновиком');
    await flushPromises();
    expect(request(1).config.activate).toBe(false);
    expect(wrapper.vm.activeId).toBe(3);
  });

  it('не удаляет действующую версию и блокирует переключение при несохранённых изменениях', async () => {
    await open();
    wrapper.vm.changeVersion('delete', version(3));
    await flushPromises();
    expect(deleteTemplateByID).not.toHaveBeenCalled();
    await changeDraft();
    wrapper.vm.changeVersion('activate', version(5));
    wrapper.vm.changeVersion('open', version(5));
    wrapper.vm.changeVersion('disable');
    expect(setActiveTemplate).not.toHaveBeenCalled();
    expect(deactivateAllTemplates).not.toHaveBeenCalled();
    expect(getTemplateFileByID).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.current.id).toBe(3);
    expect(wrapper.vm.mappings).toEqual([org, person, item]);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  it('не считает отказ включения версии успешным ответом', async () => {
    await open();
    setActiveTemplate.mockResolvedValueOnce({ message: 'Версия не найдена' });
    wrapper.vm.changeVersion('activate', version(5));
    await flushPromises();
    expect(setActiveTemplate).toHaveBeenCalledWith(9, 5, 3);
    expect(wrapper.vm.activeId).toBe(3);
    expect(wrapper.vm.current.id).toBe(3);
    expect(getTemplateFileByID).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ type: 'error', bold: 'Версия не найдена' });
  });

  it('после включения и отказа загрузки не оставляет прежний файл для записи', async () => {
    await open();
    setActiveTemplate.mockResolvedValueOnce('ОК');
    getTemplateFileByID.mockRejectedValueOnce(new Error('download failed'));
    wrapper.vm.changeVersion('activate', wrapper.vm.templates.find(t => t.id === 5));
    await flushPromises();
    expect(wrapper.vm.activeId).toBe(5);
    expect(wrapper.vm.sheet).toBeNull();
    expect(wrapper.vm.loadError).toContain('Версия включена');
  });

  it('отключает генерацию только после подтверждения, файлы остаются в истории', async () => {
    await open();
    await wrapper.get('input[aria-label="Генерация бланка"]').setValue(false);
    expect(wrapper.vm.dialog).toBe('disable');
    expect(deactivateAllTemplates).not.toHaveBeenCalled();
    deactivateAllTemplates.mockResolvedValueOnce('Отключено');
    await click('Отключить');
    await flushPromises();
    expect(deactivateAllTemplates).toHaveBeenCalledWith(9, 3);
    expect(wrapper.vm.activeId).toBe(0);
    expect(wrapper.vm.sheet).toBeNull();
    expect(wrapper.vm.templates.map(t => t.id)).toEqual([5, 3]);
    expect(deleteTemplateByID).not.toHaveBeenCalled();
  });

  it('сбрасывает состояние при смене вложения и игнорирует запоздалый результат проверки', async () => {
    await open();
    await changeDraft();
    let finish;
    apiRequest.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    wrapper.vm.review(true);
    expect(wrapper.vm.busy).toBe(true);
    const next = new ArrayBuffer(40);
    listTemplates.mockResolvedValueOnce([version(12, { is_active: true, is_draft: false, mappings: [org] })]);
    getTemplateFileByID.mockResolvedValueOnce(next);
    await wrapper.setProps({ uniqueAttachmentId: 10 });
    await flushPromises();
    finish(sample());
    await flushPromises();
    expect(getTemplateFileByID).toHaveBeenLastCalledWith(10, 12);
    expect(wrapper.vm.activeId).toBe(12);
    expect(wrapper.vm.sample).toBeNull();
    expect(viewer().props('fileBuffer')).toBe(next);
    expect(bindings().props('modelValue')).toEqual([org]);
    expect(wrapper.vm.busy).toBe(false);
    expect(wrapper.vm.dirty).toBe(false);
  });

  it('не отправляет повторный запрос во время сохранения и не применяет ответ после закрытия', async () => {
    await open();
    await changeDraft();
    let finish;
    apiRequest.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = wrapper.vm.save(false);
    await wrapper.vm.save(false);
    expect(apiRequest).toHaveBeenCalledTimes(1);
    await wrapper.setProps({ show: false });
    finish(json(version(9)));
    await first;
    expect(wrapper.vm.current).toBeNull();
    expect(wrapper.vm.templates).toEqual([]);
    expect(wrapper.vm.mappings).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });
});
