import { afterEach, describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ApplicationSearchOptions from '../ApplicationSearchOptions.vue';

const empty = { text: '', exact: false, all: false, party: false, sender: '', either: false };
let wrapper;

function open(props = {}) {
  wrapper = mount(ApplicationSearchOptions, {
    props: { show: true, value: empty, canParty: true, canSender: true, ...props },
    global: { stubs: { teleport: true } },
  });
}

afterEach(() => wrapper?.unmount());

const control = id => wrapper.get('[data-testid="' + id + '"]');
const click = id => control(id).trigger('click');
const field = label => wrapper.get('[role="group"][aria-label="' + label + '"]');

async function choose(label, option) {
  const group = field(label);
  await group.get('.base-dropdown__button').trigger('click');
  const item = group.findAll('[role="option"]').find(button => button.text() === option);
  expect(item).toBeDefined();
  await item.trigger('click');
}

describe('Дополнительные фильтры Центра заявок', () => {
  it('применяет точные фразы через запятую и оба типа, включая Бюро', async () => {
    open();
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('текущих справочников');
    expect(wrapper.text()).not.toContain('роль');
    await control('search-text').setValue('  Чистка   вентиляции, , Крыша;   ремонт ,');
    await choose('Совпадение', 'Точная фраза');
    await choose('Темы через запятую', 'Все темы');
    await choose('За кого подана', 'Арендатор');
    expect(wrapper.text()).toContain('Бюро оформило за арендаторов');
    expect(wrapper.find('.filter-tabs').exists()).toBe(false);
    await choose('Кто подал', 'Бюро');
    expect(control('search-logic-both').classes()).toContain('filter-tab--active');
    await click('search-logic-either');
    expect(wrapper.emitted('apply')).toBeUndefined();
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[{
      text: 'Чистка вентиляции, Крыша; ремонт', exact: true, all: true,
      party: true, sender: 'bureau', either: true,
    }]]);
  });

  it('сбрасывает выбор «Любое условие» при снятии одного фильтра', async () => {
    open({ value: { ...empty, text: 'крыша; ремонт', party: true, sender: 'bureau', either: true } });
    await choose('Кто подал', 'Все отправители');
    expect(wrapper.find('.filter-tabs').exists()).toBe(false);
    await choose('Кто подал', 'Арендатор');
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[
      { ...empty, text: 'крыша, ремонт', party: true, sender: 'renter' },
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
    expect(wrapper.emitted('apply')).toEqual([[updated]]);
  });

  it.each([
    [false, true, false, 'bureau'],
    [true, false, true, ''],
    [false, false, false, ''],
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
    expect(wrapper.emitted('apply')).toEqual([[{ ...empty, text: 'чистка', sender: 'bureau' }]]);
  });

  it('не применяет неизвестный тип и посторонние параметры', async () => {
    open({ value: { sender: 'unknown', either: true, other: 'ignored' } });
    await click('search-apply');
    expect(wrapper.emitted('apply')).toEqual([[empty]]);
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
