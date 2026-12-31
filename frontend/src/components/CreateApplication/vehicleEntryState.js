import { hasUnloadChoice, resetVehicleFormState } from './entryFormReset';

// При быстром повторном уходе справочник ещё не подставил ячейки номера.
const waitingNumbers = new WeakMap();

function copyCars(cars) {
  return cars.map(({ id, number, mark, mark_id, mark_name, format_id }) =>
    ({ id, number, mark, mark_id, mark_name, format_id }));
}

export function captureVehicle(editor) {
  const id = editor.editingVehicle?.id ?? null;
  const waiting = editor.vehicleEditPending && waitingNumbers.get(editor);
  // Первичную правку открыл vehicleEditState, поля пока принадлежат прошлой строке.
  if (editor.vehicleEditPending && waiting?.epoch !== editor.vehicleEditEpoch) return { id, waitingForRow: true };

  const formats = editor.availableFormats;
  const defaultFormat = formats.find(item => item.format.is_default) || formats[0];
  const formatId = waiting ? waiting.formatId : editor.selectedFormat?.format.id;
  const numberParts = waiting ? waiting.numberParts : editor.numberParts;
  const { isNumberByFact, isMarkByFact, selectedMark, selectedMarkId, markSearch,
    selectedPassageTables, selectedExistingCars } = editor;
  const pending = id != null || isNumberByFact || isMarkByFact || !!selectedMark ||
    selectedExistingCars.length > 0 || numberParts.some(Boolean);
  // Текст поиска марки можно вернуть, но он не меняет запись автомобиля.
  if (!pending && !markSearch && !selectedPassageTables.length &&
      (formatId == null || formatId === defaultFormat?.format.id)) return null;

  return {
    id, pending, isNumberByFact, isMarkByFact, selectedMark, selectedMarkId, markSearch,
    formatId, numberParts: [...numberParts], selectedPassageTables: [...selectedPassageTables],
    selectedExistingCars: copyCars(selectedExistingCars),
  };
}

export async function restoreVehicle(editor, snapshot, row) {
  resetVehicleFormState(editor);
  editor.closeExistingCarsModal();
  editor.showTooltip = editor.showExistingTooltip = false;
  editor.hideInactiveTooltip();
  // В дубликате до первого выбора разгрузка есть только в строке. Затем
  // syncUnloadPlacesToCars обновляет все строки, включая снятие всех мест.
  const places = editor.applicationUnloadPlaces;
  editor.selectedUnloadingPlaces = [...(hasUnloadChoice(editor) ? places : row?.unloadPlaces ?? [])];
  editor.$emit('by-fact-change', !!snapshot?.isNumberByFact);
  if (!snapshot) return;
  if (snapshot.waitingForRow) return editor.editVehicle(row);

  const { isNumberByFact, isMarkByFact, selectedMark, selectedMarkId, markSearch,
    selectedPassageTables, selectedExistingCars, formatId, numberParts } = snapshot;
  Object.assign(editor, {
    editingVehicle: row, isNumberByFact, isMarkByFact, selectedMark, selectedMarkId, markSearch,
    selectedPassageTables: [...selectedPassageTables], selectedExistingCars: copyCars(selectedExistingCars),
  });

  // При вводе до загрузки форматов оставляем начальный выбор справочника.
  // Исключение — строка с нераспознанным номером, для неё формат остаётся пустым.
  if (formatId == null && (!row || isNumberByFact)) return;
  const epoch = editor.vehicleEditEpoch;
  if (!editor.availableFormats.length && editor.formatsReady) {
    waitingNumbers.set(editor, { epoch, formatId, numberParts });
    editor.vehicleEditPending = true;
    try {
      await editor.formatsReady;
    } finally {
      if (waitingNumbers.get(editor)?.epoch === epoch) waitingNumbers.delete(editor);
      if (editor.vehicleEditEpoch === epoch) editor.vehicleEditPending = false;
    }
    if (editor.vehicleEditEpoch !== epoch) return;
  }
  editor.selectedFormat = editor.availableFormats.find(item => item.format.id === formatId) || null;
  // Наблюдатель numberParts в VehicleForm запустит проверки нового номера и марки.
  editor.numberParts = editor.isNumberByFact ? [] : [...numberParts];
}
