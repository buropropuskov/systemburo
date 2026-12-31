import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { apiRequest } from '@/api/client';
import { checkPersonBlacklist } from '@/api/blacklist';
import EmployeeForm from '../EmployeeForm.vue';
import { captureEmployee, restoreEmployee } from '../employeeEntryState';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/api/blacklist', () => ({ checkPersonBlacklist: vi.fn() }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 'test' }) }));

const list = [{ id: 1, name: 'По умолчанию', is_default: true }, { id: 2, name: 'Другое', patent_required: true }];
const row = { id: 1, lastName: 'А', firstName: 'Б', middleName: '', position: 'Роль', targetTables: [5],
    citizenshipId: 2, documents_hidden: true, isExisting: true, existingEmployeeId: 42, pdConsent: false };
const open = () => mount(EmployeeForm, { global: { stubs: { ExistingEmployeesModal: true } } });
const ok = value => ({ ok: true, json: async () => value });

enableAutoUnmount(afterEach);
beforeEach(() => {
    apiRequest.mockImplementation(async url => ok(url === '/citizenships' ? list : []));
    checkPersonBlacklist.mockResolvedValue(null);
});
afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
});

describe('Ввод сотрудника при смене вложения', () => {
    it('разделяет две строки № 1 и подтверждает только выбранную правку', async () => {
        const w = open();
        await flushPromises();
        const vm = w.vm;
        expect(captureEmployee(vm)).toBeNull();
        vm.editEmployee(row);
        await vm.$nextTick();
        await w.get('.completion__passport input').setValue('документ для заявки');
        await w.get('.completion__patent input').setValue('новый патент');
        await w.get('[data-testid="employee-pd-consent"]').setValue(true);
        const a = captureEmployee(vm);
        restoreEmployee(vm, null, null);
        expect(captureEmployee(vm)).toBeNull();
        const other = { ...row, lastName: 'В', existingEmployeeId: 73, targetTables: [6] };
        vm.editEmployee(other);
        expect(vm.pdConsent).toBe(false);
        const b = captureEmployee(vm);
        restoreEmployee(vm, a, row);
        await vm.$nextTick();
        expect(w.get('[data-testid="employee-pd-consent"]').element.checked).toBe(true);
        expect(w.emitted('edit-cancelled')).toBeUndefined();
        expect(w.get('.add-button').text()).toBe('Применить');
        await w.get('.add-button').trigger('click');
        expect(w.emitted('employee-updated')[0][0]).toMatchObject({
            id: 1, existingEmployeeId: 42, documents_hidden: false, sourceDocumentsHidden: true,
            passportSeriesNumber: 'документ для заявки', patentNumber: 'новый патент', pdConsent: true, targetTables: [5],
        });
        expect(captureEmployee(vm)).toBeNull();
        restoreEmployee(vm, b, other);
        expect(vm.editingEmployee.existingEmployeeId).toBe(73);
        expect(vm.selectedPassageTables).toEqual([6]);
        expect(vm.pdConsent).toBe(false);
        expect(vm.passportSeriesNumber).toBe('');
    });

    it('возвращает новую запись до загрузки справочника и ждёт разрешения шаблона на документ на посту', async () => {
        const first = open();
        await flushPromises();
        await first.setProps({ documentAtPostAllowed: true });
        first.vm.selectCitizenship(list[1]);
        first.vm.selectPermission(first.vm.availablePermissions[0]);
        await first.setData({ firstName: 'Ввод ', documentAtPost: true, selectedPassageTables: [5] });
        const draft = captureEmployee(first.vm);
        expect(draft.id).toBeNull();
        first.unmount();

        const later = Promise.withResolvers();
        apiRequest.mockImplementationOnce(() => later.promise);
        const second = open();
        restoreEmployee(second.vm, draft, null);
        expect(second.vm.documentAtPost).toBe(false);
        expect(captureEmployee(second.vm)).toEqual(draft);
        later.resolve(ok(list));
        await flushPromises();
        expect(second.vm.selectedCitizenship).toEqual(list[1]);
        await second.setProps({ documentAtPostAllowed: true });
        expect(second.vm.documentAtPost).toBe(true);
        expect(second.vm.selectedPermission).toBe(second.vm.availablePermissions[0]);
        expect(second.vm.firstName).toBe('Ввод ');
        second.vm.selectedPassageTables.push(8);
        expect(draft.tables).toEqual([5]);
    });

    it('после отмены или нового паспорта не применяет запоздалые настройки старого ввода', async () => {
        const first = open();
        await flushPromises();
        await first.setProps({ documentAtPostAllowed: true });
        first.vm.editEmployee({ ...row, documentAtPost: true });
        const a = captureEmployee(first.vm);
        const second = open();
        restoreEmployee(second.vm, a, row);
        second.vm.cancelEdit();
        await flushPromises();
        await second.setProps({ documentAtPostAllowed: true });
        expect(captureEmployee(second.vm)).toBeNull();

        await second.setProps({ documentAtPostAllowed: false });
        restoreEmployee(second.vm, a, row);
        await second.setData({ passportSeriesNumber: 'введён после возврата' });
        await second.setProps({ documentAtPostAllowed: true });
        expect(second.vm.documentAtPost).toBe(false);
        expect(second.vm.passportSeriesNumber).toBe('введён после возврата');
    });

    it('различает сохранённые настройки и неподтверждённое добавление из каталога', async () => {
        const w = open();
        await flushPromises();
        await w.setData({ selectedPassageTables: [6] });
        expect(captureEmployee(w.vm).pending).toBe(false);
        w.vm.onEmployeesSelected([{ id: 7, documents_hidden: true, passport_series_number: 'скрыто', unused: 123 }]);
        const saved = captureEmployee(w.vm);
        expect(saved.pending).toBe(true);
        expect(saved.existing[0]).not.toHaveProperty('unused');
        expect(saved.existing[0].passport_series_number).toBeNull();
        restoreEmployee(w.vm, null, null);
        expect(w.vm.selectedExistingEmployees).toEqual([]);
        restoreEmployee(w.vm, saved, null);
        w.vm.addExistingEmployees();
        expect(w.emitted('employees-added')[0][0][0]).toMatchObject({
            existingEmployeeId: 7, documents_hidden: true, pdConsent: false, targetTables: [6],
        });
    });

    it('поздний ответ проверки ЧС не относится к следующему вложению', async () => {
        const w = open();
        await flushPromises();
        vi.useFakeTimers();
        const later = Promise.withResolvers();
        checkPersonBlacklist.mockReturnValueOnce(later.promise);
        w.vm.editEmployee(row);
        await w.vm.$nextTick();
        await vi.advanceTimersByTimeAsync(500);
        expect(checkPersonBlacklist).toHaveBeenCalledTimes(1);
        restoreEmployee(w.vm, null, null);
        later.resolve({ is_blacklisted: true });
        await later.promise;
        await w.vm.$nextTick();
        expect(w.vm.blacklistInfo).toBeNull();
    });
});
