import { editorSelections, hasParkedInput } from './attachmentEntryState';
import { hasPendingItems } from './itemEntryState';
export { rememberAppliedItem } from './itemEntryState';

// Сравниваем заполнение формы, а не только нормализованное тело запроса.
// Порядок записей важен, порядок полей в объекте после редактирования — нет.
function orderedFields(_key, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
}

function hasIncompleteInput(form) {
  if (hasParkedInput(form)) return true;
  if (form.importMode || form.importUploading || form.importResult || form.pendingAttachmentKey != null ||
      form.showDuplicateConflict || form.pendingDuplicate) return true;
  const { itemsForm: items, employeeForm: person, vehicleForm: car } = form.$refs;
  if (hasPendingItems(form, items)) return true;
  if (person && (person.editingEmployee || person.pendingDocumentAtPost ||
      person.selectedExistingEmployees?.length || person.showExistingEmployeesModal || person.lastName ||
      person.firstName || person.middleName || person.position || person.passportSeriesNumber ||
      person.patentNumber || person.selectedPermission || (person.isPermissionDropdownOpen && person.permissionQuery) ||
      person.documentAtPost || person.pdConsent)) return true;
  if (car && (car.editingVehicle || car.vehicleEditPending || car.selectedExistingCars?.length || car.showExistingCarsModal ||
      car.numberParts?.some(Boolean) || car.isNumberByFact || car.isMarkByFact ||
      (car.isMarkDropdownOpen && car.markSearch) || car.selectedMark)) return true;
  return [form.employeesByAttachment, form.vehiclesByAttachment].some(groups =>
    Object.values(groups ?? {}).some(rows => rows.some(row => row.isPending)));
}

export function submissionComposition(form) {
  try {
    if (hasIncompleteInput(form)) return null;
    const dates = Object.fromEntries(Object.entries(form.attachmentDatesByAttachment)
      .map(([id, fields]) => [id, { ...fields, errors: undefined }]));
    // Согласующие и принимающие подгружаются для показа. Отправитель меняет
    // только список читателей. Места разгрузки уже синхронизированы с заявкой.
    return JSON.stringify([
      form.applicationHeader, form.message, form.readers.map(reader => reader.user_id), form.consentGiven, form.attachments,
      form.vehiclesByAttachment, form.employeesByAttachment, form.itemsByAttachment,
      dates, form.applicationUnloadPlaces, form.customFieldsByAttachment, editorSelections(form),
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
