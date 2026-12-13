import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { enableAutoUnmount, shallowMount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import CreateApplication from '../CreateApplication.vue';
import { recoverApplicationCommand } from '@/services/applicationCommand';

// Эпик blank-import, срез E2E3. Пакетный ввод остаётся в памяти формы.
// Подача большого списка не рвётся по глобальному таймауту apiRequest
// и не дублируется повторным кликом.

const notifyMock = vi.fn();
vi.mock('@/stores/deletions', () => ({
    useDeletionsStore: vi.fn(() => ({ notify: notifyMock, enqueue: vi.fn() })),
}));

const apiRequestMock = vi.fn();
const createExtendedTimeoutSignalMock = vi.fn(() => 'FAKE_EXTENDED_SIGNAL');
vi.mock('@/api/client', () => ({
    apiRequest: (...args) => apiRequestMock(...args),
    createExtendedTimeoutSignal: (...args) => createExtendedTimeoutSignalMock(...args),
}));

vi.mock('@/stores/auth', () => ({
    useAuthStore: vi.fn().mockReturnValue({ token: 'test-token' }),
}));

function okEmptyJson() {
    return { ok: true, json: vi.fn().mockResolvedValue([]) };
}

enableAutoUnmount(afterEach);

beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
    sessionStorage.clear();
    notifyMock.mockReset();
    apiRequestMock.mockReset();
    apiRequestMock.mockResolvedValue(okEmptyJson());
    createExtendedTimeoutSignalMock.mockClear();
});

async function mountApp() {
    const w = shallowMount(CreateApplication);
    await flushPromises();
    return w;
}

// Строка формы, готовая пройти submitValidation без обращения к справочникам:
// isExisting:true исключает её из "новых для привязки" - подача идёт прямиком
// в sendCompleteApplication, минуя модалку UniversalBindingModal.
async function fillSubmittableState(w) {
    w.vm.attachments = [{ local_id: 'p1', attachment_type: 'people', display_name: 'Люди' }];
    w.vm.employeesByAttachment = {
        p1: [{ id: 1, lastName: 'Иванов', firstName: 'Иван', middleName: '', isExisting: true }],
    };
    w.vm.attachmentDatesByAttachment = {
        p1: { isOneDay: true, singleDate: '02.07.2026', startTime: '09:00', endTime: '18:00', errors: {} },
    };
    // .create__form (и кнопка подачи внутри) рендерится только при выбранном вложении.
    w.vm.selectedAttachment = w.vm.attachments[0];
    w.vm.organization = 'ООО Ромашка';
    w.vm.responsiblePerson = 'Иванов И.И.';
    w.vm.phoneNumber = '+7 999 123-45-67';
    await w.vm.$nextTick();
    w.vm.consentGiven = { version: 1, hash: 'fixture' };
}

describe('CreateApplication - память формы при массовом добавлении (E2)', () => {
    afterEach(() => vi.restoreAllMocks());

    it('handleEmployeesAdded добавляет всех сотрудников без записи в хранилища', async () => {
        const w = await mountApp();
        w.vm.attachments = [{ local_id: 'p1', attachment_type: 'people', display_name: 'Люди' }];
        w.vm.employeesByAttachment = { p1: [] };
        w.vm.selectedAttachment = w.vm.attachments[0];

        const writes = vi.spyOn(Storage.prototype, 'setItem');
        apiRequestMock.mockClear();
        const bulk = Array.from({ length: 500 }, (_, i) => ({ lastName: `Сотрудник ${i}` }));
        w.vm.handleEmployeesAdded(bulk);

        await flushPromises();
        expect(writes).not.toHaveBeenCalled();
        expect(apiRequestMock).not.toHaveBeenCalled();
        expect(w.vm.employeesByAttachment.p1).toHaveLength(500);
    });

    it('handleVehiclesAdded добавляет все машины без записи в хранилища', async () => {
        const w = await mountApp();
        w.vm.attachments = [{ local_id: 'c1', attachment_type: 'cars', display_name: 'Машины' }];
        w.vm.vehiclesByAttachment = { c1: [] };
        w.vm.selectedAttachment = w.vm.attachments[0];

        const writes = vi.spyOn(Storage.prototype, 'setItem');
        apiRequestMock.mockClear();
        const bulk = Array.from({ length: 300 }, (_, i) => ({ plateNumber: `А${i}00АА777` }));
        w.vm.handleVehiclesAdded(bulk);

        await flushPromises();
        expect(writes).not.toHaveBeenCalled();
        expect(apiRequestMock).not.toHaveBeenCalled();
        expect(w.vm.vehiclesByAttachment.c1).toHaveLength(300);
    });

    it.each(['QuotaExceededError', 'SecurityError'])('ввод не зависит от доступности Storage при %s', async name => {
        const w = await mountApp();
        const writes = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('storage unavailable', name);
        });
        w.vm.attachments = [{ local_id: 'p1', attachment_type: 'people', display_name: 'Люди' }];
        w.vm.message = 'Текст открытой формы';
        await flushPromises();

        expect(w.vm.message).toBe('Текст открытой формы');
        expect(w.vm.attachments).toHaveLength(1);
        expect(notifyMock).not.toHaveBeenCalled();
        w.unmount();
        expect(writes).not.toHaveBeenCalled();
    });
});

describe('CreateApplication - подача большого списка не рвётся по таймауту (E3)', () => {
    it('submit-complete-application уходит со своим сигналом из createExtendedTimeoutSignal', async () => {
        const w = await mountApp();
        w.vm.attachments = [{ local_id: 'p1', attachment_type: 'people', display_name: 'Люди' }];
        w.vm.employeesByAttachment = {
            p1: [{ id: 1, lastName: 'Иванов', isExisting: true }],
        };
        w.vm.attachmentDatesByAttachment = {
            p1: { isOneDay: true, singleDate: '02.07.2026', startTime: '09:00', endTime: '18:00', errors: {} },
        };
        w.vm.responsiblePerson = 'Иванов И.И.';
        w.vm.phoneNumber = '+7 999 123-45-67';

        await w.vm.sendCompleteApplication();

        expect(createExtendedTimeoutSignalMock).toHaveBeenCalledTimes(1);
        const [ms] = createExtendedTimeoutSignalMock.mock.calls[0];
        expect(ms).toBeGreaterThan(10000); // куда щедрее дефолтного таймаута apiRequest

        const submitCall = apiRequestMock.mock.calls.find(
            ([path]) => path === '/applications/submit-complete-application'
        );
        expect(submitCall).toBeTruthy();
        expect(submitCall[1].signal).toBe('FAKE_EXTENDED_SIGNAL');
        expect(JSON.parse(submitCall[1].body).request_idempotency_key).toBe('test-command-key');
    });

    it('повторное нажатие "Отправить заявку" во время подачи не шлёт второй запрос', async () => {
        const w = await mountApp();
        await fillSubmittableState(w);

        let resolveSubmit;
        apiRequestMock.mockImplementation((path) => {
            if (path === '/applications/submit-complete-application') {
                return new Promise((resolve) => {
                    resolveSubmit = resolve;
                });
            }
            return Promise.resolve(okEmptyJson());
        });

        const first = w.vm.submitApplication();
        await flushPromises();
        expect(w.vm.isSubmitting).toBe(true);

        // Повторный клик, пока первая подача ещё летит - должен быть no-op.
        const second = w.vm.submitApplication();
        await flushPromises();

        resolveSubmit({
            ok: true,
            json: vi.fn().mockResolvedValue({ application_id: 1, application_number: '№ 1' }),
        });
        await Promise.all([first, second]);
        await flushPromises();

        const submitCalls = apiRequestMock.mock.calls.filter(
            ([path]) => path === '/applications/submit-complete-application'
        );
        expect(submitCalls).toHaveLength(1);
        expect(w.vm.isSubmitting).toBe(false);
    });

    it('кнопка подачи блокируется и меняет текст, пока идёт отправка', async () => {
        const w = await mountApp();
        await fillSubmittableState(w);

        let resolveSubmit;
        apiRequestMock.mockImplementation((path) => {
            if (path === '/applications/submit-complete-application') {
                return new Promise((resolve) => {
                    resolveSubmit = resolve;
                });
            }
            return Promise.resolve(okEmptyJson());
        });

        const submitPromise = w.vm.submitApplication();
        await flushPromises();
        await w.vm.$nextTick();

        const button = w.find('[data-testid="create-app-button-submit"]');
        expect(button.attributes('disabled')).toBeDefined();
        expect(button.text()).not.toBe('Отправить заявку');
        expect(w.find('[data-testid="create-app-submit-progress"]').exists()).toBe(true);

        resolveSubmit({
            ok: true,
            json: vi.fn().mockResolvedValue({ application_id: 1, application_number: '№ 1' }),
        });
        await submitPromise;
        await flushPromises();
    });
});

describe('идентификаторы файлов принадлежат только открытой форме', () => {
    it('оставляет file_ids при повторе в форме, но не восстанавливает их после закрытия', async () => {
        const w = await mountApp();
        await fillSubmittableState(w);
        w.vm.applicationFileIds = [17, 23];
        apiRequestMock.mockImplementation(async path => path === '/applications/submit-complete-application'
            ? { ok: false, status: 503, headers: new Headers(), text: async () => 'Временно недоступно' }
            : okEmptyJson());
        await w.vm.sendCompleteApplication();
        expect(w.vm.applicationFileIds).toEqual([17, 23]);
        await w.vm.sendCompleteApplication();
        const attempts = apiRequestMock.mock.calls.filter(([path]) => path === '/applications/submit-complete-application');
        expect(attempts).toHaveLength(2);
        for (const [, request] of attempts) {
            expect(JSON.parse(request.body)).toMatchObject({
                file_ids: [17, 23], request_idempotency_key: 'test-command-key',
            });
        }
        w.unmount();
        for (const storage of [localStorage, sessionStorage]) {
            expect(storage.getItem('draftApplicationState')).toBeNull();
        }
        const next = await mountApp();
        expect(next.vm.applicationFileIds).toEqual([]);
        expect(next.vm.attachments).toEqual([]);
    });
});

describe('committed command recovery before new-form validation', () => {
    it('shows the saved result without another write even when the reloaded form is empty', async () => {
        const w = await mountApp();
        const validate = vi.spyOn(w.vm, 'validateAllFields');
        recoverApplicationCommand.mockResolvedValueOnce({ application_id: 91, application_number: 'RECOVERED-91' });
        apiRequestMock.mockClear();
        await w.vm.submitApplication();
        expect(validate).not.toHaveBeenCalled();
        expect(w.vm.createdApplicationNumber).toBe('RECOVERED-91');
        expect(w.vm.showSuccessModal).toBe(true);
        expect(apiRequestMock.mock.calls.some(([path]) => path === '/applications/submit-complete-application')).toBe(false);
        w.unmount();
    });
});

// Command lifecycle is covered by applicationCommand.spec.js; retain these form contracts.
vi.mock('@/services/applicationCommand', () => ({
    prepareApplicationCommand: vi.fn(async () => ({ key: 'test-command-key' })),
    finishApplicationCommand: vi.fn(),
    resetApplicationCommand: vi.fn(async () => {}),
    recoverApplicationCommand: vi.fn(async () => null),
}));
