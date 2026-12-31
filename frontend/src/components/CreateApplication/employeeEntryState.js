import { employeeDocumentFields } from '@/utils/employeeDocuments';
import { resetEmployeeFormState } from './entryFormReset';

function defaultCitizenship(list) {
    return list.find(item => item.is_default) || list[0];
}

// Дожидаемся актуальной карточки справочника, в том числе признака обязательности патента.
export function setEmployeeCitizenship(editor, id) {
    const list = editor.availableCitizenships;
    const choice = id == null ? defaultCitizenship(list) : list.find(item => item.id === id);
    editor.selectedCitizenship = choice || null;
    editor.pendingCitizenshipId = choice ? null : id ?? null;
}

// Выбор из каталога ещё не добавлен. Берём только поля, которые читает addExistingEmployees.
function catalogueEntry(person) {
    const { id, last_name, first_name, middle_name, position, citizenship_id, citizenship_name, pd_consent_at } = person;
    return {
        id, last_name, first_name, middle_name, position, citizenship_id, citizenship_name, pd_consent_at,
        ...employeeDocumentFields(person),
    };
}

export function captureEmployee(editor) {
    const id = editor.editingEmployee?.id ?? null;
    const { lastName, firstName, middleName, position, passportSeriesNumber, patentNumber, selectedPermission, pdConsent } = editor;
    const fields = { lastName, firstName, middleName, position, passportSeriesNumber, patentNumber, selectedPermission, pdConsent };
    const citizenshipId = editor.selectedCitizenship?.id ?? editor.pendingCitizenshipId ?? null;
    const documentAtPost = editor.documentAtPost || editor.pendingDocumentAtPost === true;
    const existing = editor.selectedExistingEmployees.map(catalogueEntry);
    const tables = [...editor.selectedPassageTables];
    // После «Добавить» форма оставляет гражданство и места прохода для следующего ввода.
    const pending = id != null || documentAtPost || existing.length > 0 || Object.values(fields).some(Boolean);
    if (!pending && !tables.length && (citizenshipId == null ||
        citizenshipId === defaultCitizenship(editor.availableCitizenships)?.id)) return null;
    return { id, pending, fields, citizenshipId, documentAtPost, existing, tables };
}

export function restoreEmployee(editor, snapshot, row) {
    resetEmployeeFormState(editor);
    editor.showExistingEmployeesModal = false;
    editor.showTooltip = false;
    editor.permissionQuery = '';
    if (!snapshot) return;

    // Режим правки, привязку к каталогу и признак скрытых документов задаёт живая строка.
    editor.editingEmployee = row;
    Object.assign(editor, snapshot.fields);
    editor.selectedPassageTables = [...snapshot.tables];
    editor.selectedExistingEmployees = snapshot.existing.map(catalogueEntry);
    setEmployeeCitizenship(editor, snapshot.citizenshipId);
    // Во время загрузки правила шаблона поле выключено. Введённый паспорт важнее старого выбора.
    const atPost = snapshot.documentAtPost && !editor.passportSeriesNumber;
    editor.documentAtPost = atPost && editor.documentAtPostAllowed === true;
    editor.pendingDocumentAtPost = atPost && editor.documentAtPostAllowed === null;
    editor.checkBlacklist();
}
