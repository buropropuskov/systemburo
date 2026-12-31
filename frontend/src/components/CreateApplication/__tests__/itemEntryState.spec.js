import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import ItemsForm from '../ItemsForm.vue';
import { captureItem, restoreItem, hasPendingItems } from '../itemEntryState';
import { rememberAppliedItem, matchesSubmittedForm, submissionComposition } from '../submittedForm';

let wrapper;
beforeEach(() => {
  let key = 0;
  vi.spyOn(ItemsForm.methods, 'generateKey').mockImplementation(() => String(++key));
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function open(items = [], selectedUnloadPlaces = []) {
  const form = { items, selectedAttachment: 'A', attachmentKey: id => id };
  wrapper = mount(ItemsForm, { attachTo: document.body, props: {
    existingItems: items, selectedUnloadPlaces,
    onItemUpdated(item) {
      items.splice(items.findIndex(entry => entry.id === item.id), 1, item);
      rememberAppliedItem(form, item);
    },
  } });
  form.$refs = { itemsForm: wrapper.vm };
  return form;
}

it('сохраняет правки одинаковых номеров отдельно, включая открытую без изменений', async () => {
  const a = { id: 1, itemName: 'Коробка', quantity: 3 };
  const b = { id: 1, itemName: 'Пакет', quantity: 5 };
  const form = open([a]);
  const editor = wrapper.vm;
  expect(captureItem(editor)).toBeNull();
  editor.editItem(a);
  editor.tempItems[0].itemName = 'Ящик';
  const first = captureItem(editor);
  restoreItem(editor, null, null);
  await wrapper.setProps({ existingItems: [b] });
  expect(wrapper.get('.add-button').text()).toBe('Добавить');
  expect(captureItem(editor)).toBeNull();
  editor.editItem(b);
  const second = captureItem(editor);
  await wrapper.setProps({ existingItems: form.items });
  restoreItem(editor, first, a);
  await editor.$nextTick();
  expect(wrapper.get('.add-button').text()).toBe('Применить');
  await wrapper.get('.add-button').trigger('click');
  expect(form.items).toEqual([{ ...a, itemName: 'Ящик' }]);
  expect(hasPendingItems(form, editor)).toBe(false);
  expect(captureItem(editor)).toBeNull();
  restoreItem(editor, second, b);
  expect(editor.tempItems[0]).toMatchObject({ itemName: 'Пакет', quantity: 5 });
});

it('после смены типа отмена возвращает ввод с ключами, сохраняя актуальные места заявки', () => {
  const item = { id: 1, itemName: 'Ящик', quantity: 3 };
  open([item], [4]);
  const editor = wrapper.vm;
  editor.tempItems[0].quantity = 2;
  editor.addRow();
  editor.tempItems[1].itemName = 'Лента';
  const draft = captureItem(editor);
  expect(draft.id).toBeNull();
  editor.editItem(item);
  editor.tempItems[0].itemName = '';
  const saved = captureItem(editor);
  editor.tempItemsBackup[0].quantity = 9;
  wrapper.unmount();
  open([item], [6]);
  restoreItem(wrapper.vm, saved, item);
  expect(wrapper.vm.tempItems[0].itemName).toBe('');
  wrapper.vm.cancelEdit();
  expect(wrapper.vm.tempItems).toEqual(draft.tempItems);
  expect(wrapper.vm.selectedUnloadPlaces).toEqual([6]);
  expect(wrapper.emitted('update:unload-places')).toBeUndefined();
  restoreItem(wrapper.vm, draft, null);
  wrapper.vm.tempItems[0].quantity = 7;
  expect(draft.tempItems[0].quantity).toBe(2);
});

it('не восстанавливает применённую строку из резервной копии и отличает новый ввод', () => {
  const item = { id: 1, itemName: 'Трос', quantity: 2 };
  const form = open([item]);
  const editor = wrapper.vm;
  editor.editItem(item);
  editor.addItems();
  form.selectedAttachment = 'B';
  expect(hasPendingItems(form, editor)).toBe(true);
  form.selectedAttachment = 'A';
  editor.addRow();
  const secondKey = editor.tempItems[1].key;
  editor.tempItems[1].itemName = 'Трос';
  editor.tempItems[1].quantity = 2;
  expect(hasPendingItems(form, editor)).toBe(true);
  editor.editItem(item);
  const saved = captureItem(editor);
  restoreItem(editor, saved, item);
  editor.cancelEdit();
  expect(editor.tempItems).toEqual([{ key: secondKey, itemName: 'Трос', quantity: 2 }]);
});

it('защищает повторную отправку и без existingItems у редактора', () => {
  const item = { id: 1, itemName: 'Трос', quantity: 2 };
  const editor = { editingItem: item, tempItems: [{ key: 'k', itemName: 'Трос', quantity: 2 }] };
  const form = {
    items: [item], selectedAttachment: 'A', attachmentKey: id => id, $refs: { itemsForm: editor },
    attachmentDatesByAttachment: {}, readers: [], applicationFileIds: [], itemsByAttachment: { A: [item] },
  };
  rememberAppliedItem(form, item);
  editor.editingItem = null;
  expect(captureItem(editor)).toBeNull();
  const sent = { ids: [], composition: submissionComposition(form) };
  expect(matchesSubmittedForm(form, sent)).toBe(true);
  editor.tempItems[0].quantity = 3;
  expect(captureItem(editor).tempItems[0].quantity).toBe(3);
  expect(matchesSubmittedForm(form, sent)).toBe(false);
  editor.tempItems[0].quantity = 2;
  form.items = [];
  expect(matchesSubmittedForm(form, sent)).toBe(false);
  delete form.items;
  expect(matchesSubmittedForm(form, sent)).toBe(false);
});

it('удаление во время перехода не возвращает строку и не затрагивает следующее вложение', async () => {
  vi.useFakeTimers();
  open();
  const editor = wrapper.vm;
  editor.tempItems[0].itemName = 'Лента';
  editor.addRow();
  editor.tempItems[1].itemName = 'Трос';
  await editor.$nextTick();
  await wrapper.findAll('.remove-row-btn')[0].trigger('click');
  const draft = captureItem(editor);
  restoreItem(editor, null, null);
  editor.tempItems[0].itemName = 'Пакет';
  vi.advanceTimersByTime(300);
  expect(editor.tempItems.map(row => row.itemName)).toEqual(['Пакет']);
  restoreItem(editor, draft, null);
  expect(editor.tempItems.map(row => row.itemName)).toEqual(['Трос']);
});
