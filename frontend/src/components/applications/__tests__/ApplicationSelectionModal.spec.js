import { afterEach, describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ApplicationSelectionModal from '../ApplicationSelectionModal.vue';

function makeRow(attachment, overrides = {}) {
  return {
    application_id: 7, application_number: '20261201/007', sent_at: '2026-12-01T10:00:00Z',
    organization: 'Парк', attachment_id: attachment, type_id: 1, type_name: 'Ввоз',
    attachment_name: 'Оборудование', work_name: '', review: false, review_reason: '',
    has_template: true, ...overrides,
  };
}

const rows = [
  makeRow(601),
  makeRow(602, { attachment_name: 'Запчасти' }),
  makeRow(603, {
    application_id: 8, application_number: '20261201/008', type_id: 2, type_name: 'Вывоз',
    review: true, review_reason: 'Тип организации не указан', organization: 'Склад',
  }),
];

let wrapper;
function open(props = {}) {
  wrapper = mount(ApplicationSelectionModal, {
    props: { show: true, title: 'Ввоз и вывоз', subtitle: '2026 год', rows, ...props },
    global: { stubs: { teleport: true } },
  });
}
afterEach(() => wrapper?.unmount());

const click = name => wrapper.get('[data-testid="selection-' + name + '"]').trigger('click');
const toggles = () => wrapper.findAll('.selection-row input');
const checked = () => toggles().map(t => t.element.checked);
const disabled = name => wrapper.get('[data-testid="selection-' + name + '"]').element.disabled;

describe('Выгрузка вложений Центра', () => {
  it('считает одинаковые типы по вложениям, а заявки по идентификатору', async () => {
    open();
    expect(wrapper.text()).toContain('Ввоз №1');
    expect(wrapper.text()).toContain('Ввоз №2');
    expect(wrapper.text()).toContain('2 вложения · 1 заявка');
    expect(wrapper.text()).toContain('Тип организации не указан');
    expect(checked()).toEqual([true, true, false]);
    await click('stats');
    expect(wrapper.findAll('tbody td').map(td => td.text())).toEqual(['Парк', '1', '2', '0', '2']);
    await click('excel');
    expect(wrapper.emitted('excel')).toEqual([[{ rows: rows.slice(0, 2), withStats: true }]]);
  });

  it('управляет строками отдельно и сохраняет ручное включение при выборе найденных', async () => {
    open();
    await click('clear');
    expect(checked()).toEqual([false, false, false]);
    expect(disabled('excel')).toBe(true);
    expect(disabled('blanks')).toBe(true);
    await click('all');
    expect(checked()).toEqual([true, true, false]);
    await toggles()[2].setValue(true);
    await wrapper.findAll('.selection-row')[0].trigger('click');
    expect(checked()).toEqual([false, true, true]);
    await click('blanks');
    expect(wrapper.emitted('blanks')[0]).toEqual([rows.slice(1)]);
    await click('all');
    expect(wrapper.text()).toContain('Добавлено вручную — 1');
    expect(checked()).toEqual([true, true, true]);
    await click('stats');
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
    expect(wrapper.findAll('.selection-metrics b').map(b => b.text())).toEqual(['2', '3', '2', '1']);
    await wrapper.get('.selection-option input').setValue(false);
    await click('excel');
    expect(wrapper.emitted('excel')[0]).toEqual([{ rows, withStats: false }]);
  });

  it('отдельный бланк скачивается без смены выбора, включая ручные строки', async () => {
    open();
    await wrapper.findAll('.selection-download')[2].trigger('click');
    expect(wrapper.emitted('single')).toEqual([[rows[2]]]);
    expect(checked()).toEqual([true, true, false]);
    await toggles()[0].setValue(false);
    expect(wrapper.text()).toContain('Скачать бланк');
    await click('blanks');
    expect(wrapper.emitted('blanks')).toEqual([[[rows[1]]]]);
  });

  it('оставляет строку без бланка в Excel и не выдаёт неполный архив', async () => {
    const noTemplate = makeRow(608, { has_template: false });
    open({ rows: [rows[0], noTemplate] });
    expect(wrapper.text()).toContain('Нет бланка');
    expect(disabled('blanks')).toBe(true);
    await click('excel');
    expect(wrapper.emitted('excel')[0][0].rows).toEqual([rows[0], noTemplate]);
    await toggles()[1].setValue(false);
    expect(disabled('blanks')).toBe(false);
  });

  it('для новой выдачи и повторного открытия сбрасывает ручные отметки и вкладку', async () => {
    open();
    await toggles()[2].setValue(true);
    await click('stats');
    await wrapper.setProps({ rows: [rows[2], makeRow(610, { work_name: 'Монтаж освещения' })] });
    expect(wrapper.text()).toContain('Монтаж освещения');
    expect(checked()).toEqual([true, false]);
    await click('clear');
    await wrapper.setProps({ show: false });
    await wrapper.setProps({ show: true });
    expect(checked()).toEqual([true, false]);
    await click('excel');
    expect(wrapper.emitted('excel')[0][0].rows.map(r => r.attachment_id)).toEqual([610]);
  });

  it('показывает загрузку, ошибку и пустой ответ по отдельности, без старого списка', async () => {
    open({ loading: true });
    expect(wrapper.get('[role="status"]').text()).toContain('Загрузка');
    expect(wrapper.text()).not.toContain('Нет подходящих');
    await wrapper.setProps({ loading: false, error: 'Не удалось получить вложения' });
    expect(wrapper.get('[role="alert"]').text()).toContain('Не удалось получить вложения');
    expect(toggles()).toHaveLength(0);
    await click('retry');
    expect(wrapper.emitted('retry')).toHaveLength(1);
    await wrapper.setProps({ error: '', rows: [] });
    expect(wrapper.text()).toContain('Нет подходящих вложений');
    expect(wrapper.emitted('excel')).toBeUndefined();
    expect(wrapper.emitted('blanks')).toBeUndefined();
  });

  it('во время выгрузки не даёт изменить выбор и начать второе скачивание', async () => {
    open({ busy: true });
    expect(toggles().every(toggle => toggle.element.disabled)).toBe(true);
    await wrapper.get('.selection-row').trigger('click');
    expect(checked()).toEqual([true, true, false]);
    for (const action of ['excel', 'blanks', 'all', 'clear']) expect(disabled(action)).toBe(true);
    expect(wrapper.get('.selection-download').element.disabled).toBe(true);
    await wrapper.get('[data-testid="modal-button-close"]').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
  });
});
