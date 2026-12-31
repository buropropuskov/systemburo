// После «Применить» ItemsForm оставляет строку в полях. Помечаем только
// подтверждённое обновление списка, а не вновь набранное совпадающее значение.
const appliedItems = new WeakMap();

export function rememberAppliedItem(form, item) {
  const editor = form.$refs.itemsForm;
  const row = editor?.tempItems?.[0];
  if (row && editor.editingItem?.id === item.id) {
    appliedItems.set(editor, {
      attachment: form.attachmentKey(form.selectedAttachment), rowKey: row.key,
      id: item.id, itemName: item.itemName, quantity: item.quantity,
    });
  }
}

function inputRows(editor, rows, form) {
  const applied = appliedItems.get(editor);
  const same = applied && (!form || (form.selectedAttachment &&
    form.attachmentKey(form.selectedAttachment) === applied.attachment));
  const items = form ? form.items : editor.existingItems;
  // В отдельном редакторе может не быть списка. При повторной отправке
  // принадлежность и значения обязательно подтверждает текущий список формы.
  const saved = same && (items ? items.find(item => item.id === applied.id) : !form && applied);
  return (rows || []).filter(row => !row.removing && (!saved || row.key !== applied.rowKey ||
    saved.itemName !== row.itemName || saved.quantity !== row.quantity));
}

const hasValue = row => row.itemName || row.quantity !== 1;
const copyRows = rows => rows.map(({ key, itemName, quantity }) => ({ key, itemName, quantity }));

export function hasPendingItems(form, editor) {
  return !!editor && (!!editor.editingItem || inputRows(editor, editor.tempItems, form).some(hasValue));
}

export function captureItem(editor) {
  const rows = inputRows(editor, editor.tempItems);
  if (!editor.editingItem && !rows.some(hasValue)) return null;
  const backup = inputRows(editor, editor.tempItemsBackup);
  return {
    id: editor.editingItem?.id ?? null,
    tempItems: copyRows(rows),
    tempItemsBackup: backup.length ? copyRows(backup) : null,
  };
}

export function restoreItem(editor, snapshot, row) {
  appliedItems.delete(editor);
  clearTimeout(editor.hintTimer);
  editor.hintTimer = null;
  editor.hideInactiveTooltip?.();
  editor.showTooltip = editor.isAddingRow = editor.submitted = false;
  editor.editingItem = snapshot ? row : null;
  if (!snapshot) return editor.clearForm();
  editor.tempItems = copyRows(snapshot.tempItems);
  editor.tempItemsBackup = snapshot.tempItemsBackup && copyRows(snapshot.tempItemsBackup);
}
