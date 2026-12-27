import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { getFieldConfig } from '@/api/attachment-templates';
import { uploadImportList } from '@/api/blankImport';
import { listCitizenships } from '@/api/citizenships';
import CreateApplication from '../CreateApplication.vue';

const notify = vi.fn();
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 'test' }) }));
vi.mock('@/stores/permissions', () => ({
    usePermissionsStore: () => ({ hasPermission: key => key === 'action.import.list' }),
}));
vi.mock('@/services/applicationCommand', () => ({ recoverApplicationCommand: async () => null }));
vi.mock('@/api/client', () => ({ apiRequest: async () => ({ ok: true, json: async () => [] }) }));
vi.mock('@/api/citizenships', () => ({ listCitizenships: vi.fn(async () => []) }));
vi.mock('@/api/attachment-templates', () => ({ getFieldConfig: vi.fn() }));
vi.mock('@/api/blankImport', () => ({ uploadImportList: vi.fn() }));

function deferred() {
    let resolve, reject;
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    return { promise, resolve, reject };
}

const config = { base: [], custom: [] };
const savedRows = () => ({
    a: [{ id: 1, lastName: 'Строка А', isExisting: false }],
    b: [{ id: 2, lastName: 'Строка Б', isExisting: false }],
});
const result = (name = 'Строка из файла') => ({
    summary: { read: 1, accepted: 1, rejected: 0 },
    rows: [{ row_number: 4, employee: { last_name: name, first_name: 'Тест' }, errors: [], warnings: [] }],
});

describe('CreateApplication — ответы импорта после выхода и смены вложения', () => {
    let wrapper, upload;
    const find = id => wrapper.find('[data-testid="' + id + '"]');
    const open = () => find('employees-import-btn').trigger('click');
    const close = () => find('blank-import-close').trigger('click');
    const select = index => wrapper.vm.handleAttachmentSelected(wrapper.vm.attachments[index]);
    const drop = () => find('import-dropzone').trigger('drop', {
        dataTransfer: { files: [new File(['x'], 'blank.xlsx')] },
    });

    function expectCleanPanel() {
        expect(wrapper.vm.employeesByAttachment).toEqual(savedRows());
        expect(wrapper.vm.importResult).toBeNull();
        expect(find('blank-import-result').exists()).toBe(false);
        expect(find('import-file-input').element.disabled).toBe(false);
    }

    beforeEach(async () => {
        setActivePinia(createPinia());
        notify.mockClear();
        getFieldConfig.mockReset().mockResolvedValue(config);
        upload = deferred();
        uploadImportList.mockReset().mockReturnValueOnce(upload.promise);
        wrapper = shallowMount(CreateApplication, { global: { stubs: {
            EmployeesList: false, BlankImportPanel: false, BlankImportResult: false,
            TargetTablesGrid: false, ApplicationDataNotice: false,
        } } });
        await flushPromises();
        // При восстановлении запрашиваются настройки только первого шаблона.
        await wrapper.vm.applyDraftData({
            attachments: ['a', 'b'].map((key, index) => ({
                id: index + 1, local_id: key, display_name: key, attachment_type: 'people', blank_import_ready: true,
            })),
            employeesByAttachment: savedRows(), employeeIdCounter: 3,
        });
        wrapper.vm.allPassageTables = [{ table: { id: 10, name: 'test', display_name: 'Проход', table_type: 'people', status: 'active' } }];
        await open();
        await drop();
        expect(uploadImportList).toHaveBeenCalledWith(1, expect.any(File));
        expect(find('import-file-input').element.disabled).toBe(true);
    });

    afterEach(() => {
        wrapper.unmount();
    });

    it('добавляет принятые строки только после подтверждения и сохраняет их при закрытии', async () => {
        upload.resolve(result());
        await flushPromises();
        expect(wrapper.vm.pendingImportCount).toBe(1);
        await wrapper.get('.passage__item').trigger('click');
        await find('bim-pd-consent-checkbox').setValue(true);
        await find('bim-submit').trigger('click');
        expect(wrapper.vm.importMode).toBe(false);
        await open();
        await close();
        expect(wrapper.vm.employeesByAttachment.a).toEqual([
            savedRows().a[0], expect.objectContaining({ lastName: 'Строка из файла', targetTables: [10], pdConsent: true }),
        ]);
        expect(wrapper.vm.employeesByAttachment.b).toEqual(savedRows().b);
        expect(wrapper.vm.pendingImportCount).toBe(0);
    });

    it.each([
        ['до ответа', true], ['после ответа', false],
    ])('не возвращает старую сводку при открытии %s', async (_, reopenFirst) => {
        await close();
        if (reopenFirst) await open();
        upload.resolve(result());
        await flushPromises();
        if (!reopenFirst) await open();
        await flushPromises();
        expectCleanPanel();
    });

    it('не переносит строки в другое вложение, пока загружаются его настройки', async () => {
        const settings = deferred();
        getFieldConfig.mockReturnValueOnce(settings.promise);
        const switching = select(1);
        await vi.waitFor(() => expect(getFieldConfig).toHaveBeenCalledWith(2));
        upload.resolve(result());
        await flushPromises();
        settings.resolve(config);
        await switching;
        expect(wrapper.vm.selectedAttachment.local_id).toBe('b');
        await open();
        await flushPromises();
        expectCleanPanel();
    });

    it('игнорирует ответ после возврата к тому же вложению через другое', async () => {
        await select(1);
        expect(wrapper.vm.selectedAttachment.local_id).toBe('b');
        await select(0);
        expect(wrapper.vm.selectedAttachment.local_id).toBe('a');
        upload.resolve(result());
        await flushPromises();
        await open();
        await flushPromises();
        expectCleanPanel();
    });

    it('различает два экземпляра одного шаблона и не открывает импорт старой формы при переключении', async () => {
        wrapper.vm.attachments[1].template_id = 1;
        const switching = select(1);
        wrapper.vm.toggleImportMode();
        expect(wrapper.vm.importMode).toBe(false);
        await switching;
        await open();
        upload.resolve(result());
        await flushPromises();
        expect(wrapper.vm.selectedAttachment.local_id).toBe('b');
        expectCleanPanel();
    });

    it('при добавлении вложения блокирует старый импорт до загрузки настроек', async () => {
        const settings = deferred();
        getFieldConfig.mockReturnValueOnce(settings.promise);
        const adding = wrapper.vm.handleAttachmentAdded({ id: 3, local_id: 'c', attachment_type: 'people' });
        await vi.waitFor(() => expect(getFieldConfig).toHaveBeenCalledWith(3));
        expect(find('employees-import-btn').exists()).toBe(false);
        upload.resolve(result());
        await flushPromises();
        settings.resolve(config);
        await adding;
        await open();
        expect(wrapper.vm.selectedAttachment.local_id).toBe('c');
        expect(wrapper.vm.employeesByAttachment).toEqual({ ...savedRows(), c: [] });
        expect(wrapper.vm.importResult).toBeNull();
    });

    it('после удаления текущего вложения сохраняет выбор оставшегося и игнорирует старый ответ', async () => {
        const settings = deferred();
        getFieldConfig.mockReturnValueOnce(settings.promise);
        wrapper.vm.handleAttachmentRemoved(wrapper.vm.attachments[0]);
        await wrapper.vm.handleAttachmentSelected(null);
        settings.resolve(config);
        upload.resolve(result());
        await flushPromises();
        expect(wrapper.vm.selectedAttachment.local_id).toBe('b');
        await open();
        expect(wrapper.vm.employeesByAttachment).toEqual({ b: savedRows().b });
        expect(wrapper.vm.importResult).toBeNull();
    });

    it('не открывает удалённое вложение после запоздалой загрузки настроек', async () => {
        const settings = deferred();
        getFieldConfig.mockReturnValueOnce(settings.promise);
        const switching = select(1);
        await vi.waitFor(() => expect(getFieldConfig).toHaveBeenCalledWith(2));
        wrapper.vm.handleAttachmentRemoved(wrapper.vm.attachments[1]);
        await wrapper.vm.handleAttachmentSelected(null);
        settings.resolve(config);
        upload.resolve(result());
        await switching;
        await flushPromises();
        expect(wrapper.vm.selectedAttachment.local_id).toBe('a');
        await open();
        expect(wrapper.vm.employeesByAttachment).toEqual({ a: savedRows().a });
        expect(wrapper.vm.importResult).toBeNull();
    });

    it('при удалении нескольких вложений выбирает первое оставшееся', async () => {
        wrapper.vm.attachments.push({ id: 3, local_id: 'c', attachment_type: 'people' });
        const [a, b] = wrapper.vm.attachments;
        wrapper.vm.handleAttachmentRemoved(a);
        wrapper.vm.handleAttachmentRemoved(b);
        await wrapper.vm.handleAttachmentSelected(null);
        upload.resolve(result());
        await flushPromises();
        expect(wrapper.vm.selectedAttachment?.local_id).toBe('c');
        expect(wrapper.vm.importResult).toBeNull();
    });

    it('при объединении дубля оставляет текущие предварительные строки для проверки', async () => {
        upload.resolve(result());
        await flushPromises();
        expect(wrapper.vm.pendingImportCount).toBe(1);
        await wrapper.vm.applyPendingDuplicate({
            attachments: [{ id: 3, local_id: 'c', attachment_type: 'people' }],
        }, 'merge');
        await flushPromises();
        expect(wrapper.vm.pendingImportCount).toBe(1);
        expect(wrapper.vm.importMode).toBe(true);
        expect(wrapper.vm.employeesByAttachment.a[0]).toEqual(savedRows().a[0]);
    });

    it('после закрытия не добавляет строки, пока старая сводка ждёт справочник', async () => {
        const countries = deferred();
        listCitizenships.mockClear().mockReturnValueOnce(countries.promise);
        upload.resolve(result());
        await flushPromises();
        expect(listCitizenships).toHaveBeenCalled();
        expect(wrapper.vm.pendingImportCount).toBe(0);
        await close();
        await select(1);
        await open();
        countries.resolve([]);
        await flushPromises();
        expectCleanPanel();
    });

    it('не сообщает об ошибке закрытой загрузки', async () => {
        await close();
        notify.mockClear();
        upload.reject(new Error('Ошибка разбора'));
        await flushPromises();
        expect(notify).not.toHaveBeenCalled();
    });

    it('показывает ошибку текущей загрузки и разрешает повтор', async () => {
        upload.reject(new Error('Ошибка разбора'));
        await flushPromises();
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', bold: 'Ошибка разбора' }));
        expectCleanPanel();
    });

    it('завершение прежней загрузки не снимает занятость новой', async () => {
        await close();
        await open();
        const current = deferred();
        uploadImportList.mockReturnValueOnce(current.promise);
        await drop();
        expect(uploadImportList).toHaveBeenCalledTimes(2);
        upload.resolve(result());
        await flushPromises();
        expect(wrapper.vm.importResult).toBeNull();
        expect(find('import-file-input').element.disabled).toBe(true);
        current.resolve(result('Новый файл'));
        await flushPromises();
        expect(wrapper.vm.importUploading).toBe(false);
        expect(wrapper.vm.employeesByAttachment.a).toEqual([
            savedRows().a[0], expect.objectContaining({ lastName: 'Новый файл', isPending: true }),
        ]);
    });
});
