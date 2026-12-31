import { afterEach, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { apiRequest } from '@/api/client';
import EmployeeForm from '../EmployeeForm.vue';
import attachmentEntryState from '../attachmentEntryState';
import applicationDocumentRule from '../applicationDocumentRule';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/api/blacklist', () => ({ checkPersonBlacklist: vi.fn().mockResolvedValue(null) }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 'test' }) }));

enableAutoUnmount(afterEach);
afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); });
const ok = value => ({ ok: true, json: async () => value });

async function returnToEmployee(required = false) {
    const later = Promise.withResolvers();
    let loads = 0;
    apiRequest.mockImplementation(async url => {
        if (url === '/attachments/11/document-at-post') return ++loads === 1 ? ok({ allowed: true }) : later.promise;
        if (url === '/attachments/22/document-at-post') return ok({ allowed: false });
        return ok(url === '/citizenships' ? [{ id: 1, name: 'По умолчанию', is_default: true }] : []);
    });
    const row = { id: 1, lastName: 'А', firstName: 'Б', middleName: '', position: 'Роль',
        citizenshipId: 1, targetTables: [5], pdConsent: true, documentAtPost: false };
    const attachments = [11, 22].map(id => ({ id, template_id: id, attachment_type: 'people' }));
    const host = mount({
        components: { EmployeeForm },
        mixins: [attachmentEntryState, applicationDocumentRule],
        data: () => ({ attachments, selectedAttachment: attachments[0], fields: { passport: { visible: true, required } } }),
        methods: {
            attachmentKey: item => item?.id,
            rowsForAttachment: (_type, key) => key === 11 ? [row] : [],
        },
        template: '<EmployeeForm ref="employeeForm" :field-config="fields" :document-at-post-allowed="documentAtPostAllowed" />',
    }, { global: { stubs: { ExistingEmployeesModal: true } } });
    await flushPromises();
    const editor = host.getComponent(EmployeeForm);
    editor.vm.editEmployee(row);
    await editor.get('.document-at-post-choice input').setValue(true);
    expect(editor.vm.canAddEmployee).toBe(true);
    host.vm.selectedAttachment = host.vm.attachments[1];
    await flushPromises();
    expect(editor.vm.editingEmployee).toBeNull();
    host.vm.selectedAttachment = host.vm.attachments[0];
    await flushPromises();
    expect(loads).toBe(2);
    expect(editor.get('.add-button').text()).toBe('Применить');
    expect(editor.vm.pendingDocumentAtPost).toBe(true);
    return { editor, later, host };
}

it.each(['разрешено', 'запрещено', 'ошибка', '403'])('ожидает правило при необязательном паспорте — %s', async outcome => {
    const { editor, later } = await returnToEmployee();
    const button = editor.get('.add-button');
    await button.trigger('click');
    expect(editor.emitted('employee-updated')).toBeUndefined();
    expect(button.element.disabled).toBe(true);
    const allowed = outcome === 'разрешено';
    if (outcome === 'ошибка') {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        later.reject(new Error('Ошибка проверки'));
    } else if (outcome === '403') {
        later.resolve({ ok: false, status: 403, json: async () => ({ allowed: true }) });
    } else {
        later.resolve(ok({ allowed }));
    }
    await flushPromises();
    expect(editor.vm.pendingDocumentAtPost).toBe(false);
    expect(editor.vm.documentAtPost).toBe(allowed);
    expect(editor.find('.document-at-post-choice input').exists()).toBe(allowed);
    expect(button.element.disabled).toBe(false);
    expect(editor.emitted('employee-updated')).toBeUndefined();
    await button.trigger('click');
    expect(editor.emitted('employee-updated')).toEqual([[expect.objectContaining({ id: 1, documentAtPost: allowed })]]);
});

it('при запрете и обязательном паспорте ждёт заполнения паспорта', async () => {
    const { editor, later } = await returnToEmployee(true);
    later.resolve(ok({ allowed: false }));
    await flushPromises();
    expect(editor.vm.pendingDocumentAtPost).toBe(false);
    expect(editor.get('.add-button').element.disabled).toBe(true);
    await editor.get('.completion__passport input').setValue('новый паспорт');
    await editor.get('.add-button').trigger('click');
    expect(editor.emitted('employee-updated')[0][0]).toMatchObject({ documentAtPost: false, passportSeriesNumber: 'новый паспорт' });
});

it('не блокирует замену выбора паспортом и игнорирует запоздалое разрешение', async () => {
    const { editor, later } = await returnToEmployee();
    await editor.get('.completion__passport input').setValue('введённый документ');
    await editor.get('.add-button').trigger('click');
    expect(editor.emitted('employee-updated')[0][0]).toMatchObject({ documentAtPost: false, passportSeriesNumber: 'введённый документ' });
    later.resolve(ok({ allowed: true }));
    await flushPromises();
    expect(editor.vm.documentAtPost).toBe(false);
});
