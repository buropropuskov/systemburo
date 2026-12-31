import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { ORG_TYPES } from '@/constants/orgTypes';
import ApplicationSearchOptions from '../ApplicationSearchOptions.vue';

const empty = { text: '', exact: false, all: false, party: [], sender: [], either: false };
const senderTypes = [
  { id: 28, name: 'Арендатор', code: 'renter' },
  { id: 71, name: 'Бюро пропусков', code: 'buropropuskov' },
  { id: 55, name: 'Охрана', code: 'guard' },
];
let wrapper;

function open(props = {}) {
  wrapper = mount(ApplicationSearchOptions, {
    props: {
      show: true, value: empty, canParty: true, canSender: true,
      senderTypes, senderState: 'ready', ...props,
    },
    global: { stubs: { teleport: true } },
  });
}

afterEach(() => wrapper?.unmount());

const control = id => wrapper.get('[data-testid="' + id + '"]');
const click = id => control(id).trigger('click');
const field = label => wrapper.get('[role="group"][aria-label="' + label + '"]');

const trigger = label => field(label).get('.base-dropdown__button');

async function expand(label) {
  const button = trigger(label);
  if (button.attributes('aria-expanded') !== 'true') await button.trigger('click');
}

async function choose(label, option) {
  await expand(label);
  const group = field(label);
  const item = group.findAll('[role="option"]').find(button => button.text() === option);
  expect(item).toBeDefined();
  await item.trigger('click');
}

describe('Дополнительные фильтры Центра заявок', () => {
  it('применяет точные фразы через запятую и оба типа, включая Бюро', async () => {
    open();
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('текущие данные справочников');
    expect(wrapper.text()).not.toContain('роль');
    await control('search-text').setValue('  Чистка   вентиляции, , Крыша;   ремонт ,');
    await choose('Совпадение', 'Точная фраза');
    await choose('Темы через запятую', 'Все темы');
    await choose('За кого подана', 'Арендатор');
    expect(wrapper.text()).toContain('Бюро оформило за арендаторов');
    expect(wrapper.find('.filter-tabs').exists()).toBe(false);
    await choose('Кто подал', 'Бюро пропусков');
    expect(control('search-logic-both').classes()).toContain('filter-tab--active');
    await click('search-logic-either');
    expect(wrapper.emitted('apply')).toBeUndefined();
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[{
      text: 'Чистка вентиляции, Крыша; ремонт', exact: true, all: true,
      party: ['Арендатор'], sender: [71], either: true,
    }]]);
  });

  it('сбрасывает выбор «Любое условие» при снятии одного фильтра', async () => {
    open({ value: { ...empty, text: 'крыша; ремонт', party: true, sender: 'bureau', either: true } });
    expect(trigger('Кто подал').text()).toContain('Бюро пропусков');
    await expand('Кто подал');
    await click('base-dropdown-clear');
    expect(trigger('Кто подал').text()).toContain('Все отправители');
    expect(wrapper.find('.filter-tabs').exists()).toBe(false);
    await choose('Кто подал', 'Арендатор');
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[
      { ...empty, text: 'крыша, ремонт', party: ['Арендатор'], sender: [28] },
    ]]);
  });

  it.each(['search-cancel', 'modal-button-close'])('не применяет изменения через %s и перечитывает фильтры', async id => {
    const value = { ...empty, text: 'ввоз' };
    open({ value });
    await control('search-text').setValue('не применять');
    await choose('За кого подана', 'Арендатор');
    await click(id);
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(wrapper.emitted('apply')).toBeUndefined();
    expect(value).toEqual({ ...empty, text: 'ввоз' });
    await wrapper.setProps({ show: false });
    const updated = { ...empty, text: 'вывоз', exact: true, sender: 'bureau' };
    await wrapper.setProps({ show: true, value: updated });
    expect(control('search-text').element.value).toBe('вывоз');
    expect(field('Кто подал').text()).toContain('Бюро');
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[{ ...updated, sender: [71] }]]);
  });

  it.each([
    [false, true, [], [71]],
    [true, false, ['Арендатор'], []],
    [false, false, [], []],
  ])('исключает недоступные условия при canParty=%s и canSender=%s', async (canParty, canSender, party, sender) => {
    open({ canParty, canSender, value: { ...empty, party: true, sender: 'bureau', either: true } });
    expect(wrapper.text().includes('За кого подана')).toBe(canParty);
    expect(wrapper.text().includes('Кто подал')).toBe(canSender);
    expect(wrapper.find('.filter-tabs').exists()).toBe(false);
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[{ ...empty, party, sender }]]);
  });

  it('после отзыва и возврата права не восстанавливает скрытый выбор и сохраняет ввод', async () => {
    open({ value: { ...empty, party: true, sender: 'bureau', either: true } });
    await control('search-text').setValue('чистка');
    await wrapper.setProps({ canParty: false });
    await wrapper.setProps({ canParty: true });
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[{ ...empty, text: 'чистка', sender: [71] }]]);
  });

  it('не применяет неизвестный тип и посторонние параметры', async () => {
    open({ value: { sender: 'unknown', either: true, other: 'ignored' } });
    expect(control('search-apply').element.disabled).toBe(true);
    await click('search-apply');
    expect(wrapper.emitted('apply')).toBeUndefined();
    await click('search-remove-senders');
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[empty]]);
  });

  it('показывает типы справочников с переключателями и передаёт типы организаций и ID отправителей', async () => {
    open();
    await expand('За кого подана');
    const parties = field('За кого подана').findAll('[role="option"]');
    expect(parties.map(item => item.text())).toEqual(ORG_TYPES);
    expect(parties.every(item => item.classes().includes('base-dropdown__item--switch'))).toBe(true);
    await choose('За кого подана', 'Подрядчик');
    await choose('За кого подана', 'Отдел');
    expect(trigger('За кого подана').text()).toBe('Подрядчик, Отдел');
    await choose('За кого подана', 'Компания');
    expect(trigger('За кого подана').text()).toBe('Выбрано: 3');
    await choose('Кто подал', 'Охрана');
    await choose('Кто подал', 'Арендатор');
    expect(trigger('Кто подал').text()).toBe('Арендатор, Охрана');
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false);
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[{
      ...empty, party: ['Подрядчик', 'Отдел', 'Компания'], sender: [55, 28],
    }]]);
  });

  it('заменяет длинные названия в кнопке счётчиком, но показывает их целиком в списке', async () => {
    const name = 'Ответственный за согласование';
    open({ value: { ...empty, sender: [55] }, senderTypes: [{ id: 55, name, code: 'custom' }] });
    expect(trigger('Кто подал').text()).toBe('Выбрано: 1');
    await expand('Кто подал');
    expect(field('Кто подал').get('[role="option"]').text()).toBe(name);
  });

  it('предупреждает о пределе числа типов до применения фильтра', async () => {
    const types = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, name: 'Тип ' + i, code: 't' + i }));
    open({ value: { ...empty, sender: types.map(t => t.id) }, senderTypes: types });
    expect(wrapper.text()).toContain('не более 100 типов');
    expect(control('search-apply').element.disabled).toBe(true);
    await choose('Кто подал', 'Тип 0');
    expect(control('search-apply').element.disabled).toBe(false);
    await click('search-apply');
    expect(wrapper.emitted('apply')[0][0].sender).toHaveLength(100);
  });

  it('заново измеряет открытый список при появлении и скрытии вкладок логики', async () => {
    open({ value: { ...empty, party: ['Компания'] } });
    await expand('Кто подал');
    const menu = field('Кто подал').get('.base-dropdown').element;
    const measure = vi.spyOn(menu, 'getBoundingClientRect');
    await choose('Кто подал', 'Охрана');
    expect(wrapper.find('.filter-tabs').exists()).toBe(true);
    expect(measure).toHaveBeenCalled();
    measure.mockClear();
    await choose('Кто подал', 'Охрана');
    expect(wrapper.find('.filter-tabs').exists()).toBe(false);
    expect(measure).toHaveBeenCalled();
    expect(trigger('Кто подал').attributes('aria-expanded')).toBe('true');
    measure.mockRestore();
  });

  it('сохраняет старый выбор и новый ввод при ошибке и повторной загрузке справочника', async () => {
    open({ value: { ...empty, party: true, sender: 'renter', either: true }, senderTypes: [], senderState: 'idle' });
    expect(control('search-apply').element.disabled).toBe(true);
    await control('search-text').setValue('вентиляция');
    await wrapper.setProps({ senderState: 'loading' });
    expect(trigger('Кто подал').element.disabled).toBe(true);
    await wrapper.setProps({ senderState: 'error' });
    expect(wrapper.text()).toContain('Выбор сохранён');
    await click('search-apply');
    expect(wrapper.emitted('apply')).toBeUndefined();
    await click('search-retry-senders');
    expect(wrapper.emitted('retry-senders')).toHaveLength(1);
    await wrapper.setProps({ senderState: 'ready', senderTypes });
    expect(trigger('Кто подал').text()).toBe('Арендатор');
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[{
      ...empty, text: 'вентиляция', party: ['Арендатор'], sender: [28], either: true,
    }]]);
  });

  it('при сбое справочника разрешает поиск после явного снятия отправителя', async () => {
    open({ value: { ...empty, party: ['Отдел'], sender: [55], either: true } });
    await wrapper.setProps({ senderState: 'error', senderTypes: [] });
    expect(control('search-apply').element.disabled).toBe(true);
    await click('search-clear-senders');
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[{ ...empty, party: ['Отдел'] }]]);
  });

  it('удаляет только недоступные типы и только по команде пользователя', async () => {
    const value = { ...empty, party: ['Компания', 'Старый тип'], sender: [55, 71], either: true };
    open({ value });
    await wrapper.setProps({ senderTypes: senderTypes.filter(item => item.id !== 71) });
    expect(control('search-apply').element.disabled).toBe(true);
    await click('search-remove-parties');
    expect(control('search-apply').element.disabled).toBe(true);
    await click('search-remove-senders');
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[{ ...empty, party: ['Компания'], sender: [55], either: true }]]);
    expect(value.sender).toEqual([55, 71]);
    expect(value.party).toEqual(['Компания', 'Старый тип']);
  });

  it.each([
    ['240 символов', 'я'.repeat(241), 'я'.repeat(238) + ',д'],
    ['8 тем', Array(9).fill('ремонт').join(','), Array(8).fill('ремонт').join(', ')],
    ['24 слов', Array(25).fill('слово').join(' '), Array(24).fill('слово').join(' ')],
  ])('проверяет предел %s без потери текста', async (hint, invalid, valid) => {
    open();
    await control('search-text').setValue(invalid);
    expect(control('search-text').element.value).toBe(invalid);
    expect(wrapper.get('[role="alert"]').text()).toContain(hint);
    expect(control('search-apply').element.disabled).toBe(true);
    await click('search-apply');
    expect(wrapper.emitted('apply')).toBeUndefined();
    await control('search-text').setValue(valid);
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[{ ...empty, text: valid }]]);
  });
});
