// Сравниваем заполнение формы, а не только нормализованное тело запроса.
// Порядок записей важен, порядок полей в объекте после редактирования — нет.
function orderedFields(_key, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
}

// ItemsForm после «Применить» сохраняет значения в редакторе. Только успешное
// событие обновления связывает строку ввода с конкретной позицией списка.
const appliedItems = new WeakMap();

export function rememberAppliedItem(form, item) {
  const editor = form.$refs.itemsForm;
  const row = editor?.tempItems?.[0];
  if (row && editor.editingItem?.id === item.id) {
    appliedItems.set(editor, {
      attachment: form.attachmentKey(form.selectedAttachment), rowKey: row.key, id: item.id,
    });
  }
}

function hasPendingItems(form, editor) {
  if (!editor) return false;
  if (editor.editingItem) return true;
  const applied = appliedItems.get(editor);
  return editor.tempItems?.some(row => {
    if (!row.itemName && row.quantity === 1) return false;
    if (!applied || row.key !== applied.rowKey || !form.selectedAttachment ||
        form.attachmentKey(form.selectedAttachment) !== applied.attachment) return true;
    const saved = form.items.find(item => item.id === applied.id);
    return !saved || saved.itemName !== row.itemName || saved.quantity !== row.quantity;
  });
}

function hasIncompleteInput(form) {
  if (form.importMode || form.importUploading || form.importResult || form.pendingAttachmentKey != null ||
      form.showDuplicateConflict || form.pendingDuplicate) return true;
  const { itemsForm: items, employeeForm: person, vehicleForm: car } = form.$refs;
  if (hasPendingItems(form, items)) return true;
  if (person && (person.editingEmployee || person.showExistingEmployeesModal || person.lastName ||
      person.firstName || person.middleName || person.position || person.passportSeriesNumber ||
      person.patentNumber || person.selectedPermission || (person.isPermissionDropdownOpen && person.permissionQuery) ||
      person.documentAtPost || person.pdConsent)) return true;
  if (car && (car.editingVehicle || car.vehicleEditPending || car.showExistingCarsModal ||
      car.numberParts?.some(Boolean) || car.isNumberByFact || car.isMarkByFact ||
      (car.isMarkDropdownOpen && car.markSearch) || car.selectedMark)) return true;
  return [form.employeesByAttachment, form.vehiclesByAttachment].some(groups =>
    Object.values(groups ?? {}).some(rows => rows.some(row => row.isPending)));
}

// Фоновая загрузка справочника устанавливает значение по умолчанию в пустом
// редакторе. Сравниваем только отклонение от него. В добавленных строках
// гражданство и формат номера остаются частью данных независимо от источника.
function editorSelections(person, car) {
  const citizenships = person?.availableCitizenships || [];
  const formats = car?.availableFormats || [];
  const citizenship = citizenships.find(entry => entry.is_default) || citizenships[0];
  const format = formats.find(entry => entry.format.is_default) || formats[0];
  const citizenshipId = person?.selectedCitizenship?.id;
  const formatId = car?.selectedFormat?.format?.id;
  return [
    citizenshipId === citizenship?.id ? null : citizenshipId,
    formatId === format?.format?.id ? null : formatId,
    person?.selectedPassageTables || [], car?.selectedPassageTables || [],
  ];
}

export function submissionComposition(form) {
  try {
    if (hasIncompleteInput(form)) return null;
    const { employeeForm: person, vehicleForm: car } = form.$refs;
    const dates = Object.fromEntries(Object.entries(form.attachmentDatesByAttachment)
      .map(([id, fields]) => [id, { ...fields, errors: undefined }]));
    // Согласующие и принимающие подгружаются для показа. Отправитель меняет
    // только список читателей. Места разгрузки уже синхронизированы с заявкой.
    return JSON.stringify([
      form.applicationHeader, form.message, form.readers.map(reader => reader.user_id), form.consentGiven, form.attachments,
      form.vehiclesByAttachment, form.employeesByAttachment, form.itemsByAttachment,
      dates, form.applicationUnloadPlaces, form.customFieldsByAttachment, editorSelections(person, car),
    ], orderedFields);
  } catch {
    // Нельзя подтвердить совпадение — оставим ввод для решения отправителя.
    return null;
  }
}

export function matchesSubmittedForm(form, sent) {
  return sent?.composition != null && !form.pendingFileCount && !form.deferBuffer?.files.length &&
    sent.ids.length === form.applicationFileIds.length &&
    sent.ids.every((id, i) => form.applicationFileIds[i] === id) &&
    sent.composition === submissionComposition(form);
}
