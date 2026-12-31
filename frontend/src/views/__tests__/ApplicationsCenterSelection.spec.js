import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ApplicationsCenter from '../ApplicationsCenter.vue';
import { useAuthStore } from '@/stores/auth';
import { usePermissionsStore } from '@/stores/permissions';
import { apiRequest } from '@/api/client';
import { downloadApplicationsRegistry, getApplicationsPaginated } from '@/api/applications';
import { downloadSelectionBlanks, exportSelection, listCenterAttachmentTypes, previewSelection } from '@/api/applicationSelection';

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn(async () => ({ ok: false, json: async () => ({}), text: async () => '' })),
}));
vi.mock('@/api/applications', () => ({
  getApplicationsPaginated: vi.fn(), getApplicationById: vi.fn(), downloadApplicationsRegistry: vi.fn(),
}));
vi.mock('@/api/applicationSelection', () => ({
  listCenterAttachmentTypes: vi.fn(), previewSelection: vi.fn(), exportSelection: vi.fn(), downloadSelectionBlanks: vi.fn(),
}));
vi.mock('@/utils/notificationSound', () => ({ playPreset: vi.fn(), SOUND_PRESETS: [] }));
vi.mock('@/services/eventStream', () => ({
  default: {
    connect: vi.fn(), disconnect: vi.fn(), subscribe: vi.fn(() => () => {}), onStatus: vi.fn(() => () => {}),
  },
}));

const stubs = {
  teleport: true, RefreshButton: true, ApplicationDetail: true, DateFilter: true, FilterTabs: true,
  SkeletonTransition: { template: '<div><slot /></div>' }, SkeletonTable: true, LoaderSpinner: true,
  DownloadBlanksModal: true, ApplicationTags: true, ApplicationsFilterModal: true, BaseDropdown: true,
};

// Окна зарегистрированы через defineAsyncComponent в mixin. Локальные компоненты
// заменяют их до первого рендера, поэтому проверка событий не зависит от кеша импорта.
const dialogs = {
  ApplicationSearchOptions: {
    name: 'SearchStub', props: ['show', 'value', 'canParty', 'canSender', 'senderTypes', 'senderState'],
    emits: ['apply', 'close', 'retry-senders'],
    template: '<section />',
  },
  ApplicationSelectionModal: {
    name: 'SelectionStub', props: ['show', 'rows', 'busy', 'loading', 'error', 'title', 'subtitle'],
    emits: ['retry', 'close', 'single', 'excel', 'blanks'], template: '<section />',
  },
};

const first = { attachment_id: 31, application_id: 11, type_name: 'Работы', work_name: 'Ремонт', review: false };
const second = { ...first, attachment_id: 32, review: true, work_name: 'Осмотр', review_reason: 'Тип организации не указан' };
const types = [{ id: 8, display_name: 'Ввоз', is_active: true }, { id: 9, display_name: 'Вывоз', is_active: true }];
const archived = { id: 29, name: 'Вывоз', is_active: false };
const senderTypes = [
  { id: 3, name: 'Подрядчик', code: 'contractor' },
  { id: 12, name: 'Диспетчер', code: 'dispatcher' },
];
const actors = { party: ['Арендатор', 'Подрядчик'], sender: [3, 12], either: true };
const actorRights = ['page.admin.directories', 'page.admin.users', 'action.export.applications'];
const senderResponse = (types = senderTypes) => ({ ok: true, json: async () => types });
const failed = async () => ({ ok: false, json: async () => ({}), text: async () => '' });
function mockSenders(load) {
  apiRequest.mockImplementation((path, options) => path === '/user-types' ? load(options) : failed());
}
let wrapper;

async function openCenter(rights = ['action.export.applications'], query = {}) {
  const permissions = usePermissionsStore();
  permissions.mode = 'normal';
  permissions.effective = Object.fromEntries(['page.center', ...rights].map(key => [key, { value: 'allow', source: 'role' }]));
  wrapper = mount({
    ...ApplicationsCenter,
    components: { ...ApplicationsCenter.components, ...dialogs },
  }, {
    global: {
      stubs,
      mocks: { $route: { query }, $router: { push: vi.fn(), replace: vi.fn().mockResolvedValue(undefined) } },
    },
  });
  await flushPromises();
  return wrapper.vm;
}

describe('Центр заявок — дополнительные условия и выбор вложений', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiRequest.mockImplementation(failed);
    setActivePinia(createPinia());
    useAuthStore().token = 'test-token';
    listCenterAttachmentTypes.mockReset().mockResolvedValue(types);
    getApplicationsPaginated.mockResolvedValue({ items: [], meta: { total: 0, page: 1, per_page: 30 } });
    previewSelection.mockResolvedValue({ rows: [first, second], revision: 'v1' });
  });
  afterEach(() => wrapper?.unmount());

  it('передаёт типы и общий поиск вместе, после сброса снова выгружает реестр напрямую', async () => {
    const vm = await openCenter();
    expect(vm.stateFilters[0].field).toBe('selectedAttachmentTypes');
    const typesDropdown = wrapper.findAllComponents({ name: 'BaseDropdown' })
      .find(dropdown => dropdown.attributes('data-testid') === 'center-filter-attachment-types');
    expect(typesDropdown.props('switchOptions')).toBe(true);
    vm.searchQuery = '123';
    typesDropdown.vm.$emit('update:modelValue', [8, 9]);
    await flushPromises();
    const params = { attachment_type_ids: '8,9', search_query: '123' };
    expect(typesDropdown.props('selectionText')).toBe('Ввоз и вывоз');
    expect(getApplicationsPaginated).toHaveBeenLastCalledWith(expect.objectContaining(params));
    await wrapper.get('[data-testid="center-button-export-desktop"]').trigger('click');
    expect(previewSelection).toHaveBeenCalledWith(expect.objectContaining(params), expect.anything());
    expect(downloadApplicationsRegistry).not.toHaveBeenCalled();
    wrapper.getComponent({ name: 'SelectionStub' }).vm.$emit('close');
    await wrapper.get('[data-testid="center-button-reset-filters"]').trigger('click');
    expect(vm.hasActiveFilters).toBe(false);
    expect(vm.selectionDialog.show).toBe(false);
    vm.searchQuery = '456';
    await wrapper.get('[data-testid="center-button-export-desktop"]').trigger('click');
    expect(downloadApplicationsRegistry).toHaveBeenCalledWith(expect.objectContaining({ search_query: '456' }));
    expect(vm.buildApplicationsFilterParams()).not.toHaveProperty('attachment_type_ids');
  });

  it('показывает похожие номера отдельной группой при поиске с типом вложения', async () => {
    const vm = await openCenter();
    vm.selectedAttachmentTypes = [8];
    vm.searchQuery = '002';
    await flushPromises();
    vm.applications = [{ id: 11 }, { id: 12, similar_plate: true }];
    vm.total = 2;
    expect(vm.selectionActive).toBe(true);
    expect(vm.applicationGroups).toMatchObject([
      { label: 'Заявок: 2', apps: [{ id: 11 }] },
      { label: 'Похожие номера', apps: [{ id: 12 }] },
    ]);
  });

  it.each([
    ['page.admin.directories', true, false],
    ['page.admin.users', false, true],
    ['action.export.applications', false, false],
  ])('условия доступны по собственным правам — %s', async (right, canParty, canSender) => {
    const vm = await openCenter([right]);
    await wrapper.get('[data-testid="center-button-more"]').trigger('click');
    const options = wrapper.getComponent({ name: 'SearchStub' });
    expect(options.props()).toMatchObject({ show: true, value: vm.searchOptions, canParty, canSender });
    expect(apiRequest.mock.calls.filter(([url]) => url === '/user-types')).toHaveLength(canSender ? 1 : 0);
    options.vm.$emit('apply', { ...vm.searchOptions, text: 'Ремонт' });
    await flushPromises();
    expect(vm.searchOptionsOpen).toBe(false);
    expect(vm.buildApplicationsFilterParams()).toMatchObject({ work_query: 'Ремонт', archive: 'false' });
    expect(wrapper.find('[data-testid="center-button-export-desktop"]').exists()).toBe(right === 'action.export.applications');
    await wrapper.get('[data-testid="center-button-reset-filters"]').trigger('click');
    expect(vm.buildApplicationsFilterParams()).not.toHaveProperty('work_query');
  });

  it('выбирает несколько типов в обеих группах и возвращает обычный реестр после сброса', async () => {
    const load = vi.fn().mockResolvedValue(senderResponse());
    mockSenders(load);
    const vm = await openCenter(actorRights);
    expect(load).not.toHaveBeenCalled();
    expect(vm.selectionFilterLabel).toBe('Ещё');
    await wrapper.get('[data-testid="center-button-more"]').trigger('click');
    await flushPromises();
    const modal = wrapper.getComponent({ name: 'SearchStub' });
    expect(modal.props()).toMatchObject({ senderState: 'ready', senderTypes });
    const draft = { ...vm.searchOptions, ...actors, party: [...actors.party], sender: [...actors.sender] };
    modal.vm.$emit('apply', draft);
    draft.party.pop();
    draft.sender.pop();
    await flushPromises();
    const params = { party_types: 'Арендатор,Подрядчик', sender_type_ids: '3,12', tenant_logic: 'either', archive: 'false' };
    expect(load).toHaveBeenCalledTimes(1);
    expect(vm.selectionFilterLabel).toBe('Ещё · 2');
    expect(vm.hasActiveFilters).toBe(true);
    expect(getApplicationsPaginated).toHaveBeenLastCalledWith(expect.objectContaining(params));
    await vm.exportRegistry();
    expect(previewSelection).toHaveBeenCalledWith(params, expect.any(AbortSignal));
    expect(vm.selectionDialog.subtitle).toContain('Арендатор, Подрядчик или Кто подал — Подрядчик, Диспетчер');
    vm.closeSelection();
    await wrapper.get('[data-testid="center-button-reset-filters"]').trigger('click');
    await flushPromises();
    expect(vm.hasActiveFilters).toBe(false);
    expect(vm.selectionActive).toBe(false);
    expect(vm.selectionFilterLabel).toBe('Ещё');
    expect(vm.selectionParams()).toEqual({});
    await vm.exportRegistry();
    expect(downloadApplicationsRegistry).toHaveBeenCalledExactlyOnceWith({ archive: 'false' });
  });

  it('различает совпадающие названия в списке и сводке, оставляет доступными типы без подписи', async () => {
    mockSenders(async () => senderResponse([
      ...senderTypes, { id: 33, name: ' диспетчер ', code: 'dispatch' }, { id: 41, name: ' ', code: 'other' },
    ]));
    const vm = await openCenter(actorRights);
    vm.openSearchOptions();
    await flushPromises();
    expect(vm.senderTypes.map(t => t.name)).toEqual(['Подрядчик', 'Диспетчер · №12', 'диспетчер · №33', 'Тип №41']);
    vm.applySearchOptions({ ...actors, sender: [12, 41] });
    expect(vm.selectionSummary).toContain('Диспетчер · №12, Тип №41');
    expect(vm.selectionParams().sender_type_ids).toBe('12,41');
  });

  it('сохраняет ID при ошибке и исчезновении одного типа, разрешает выгрузку после сверки', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('Ошибка загрузки'))
      .mockResolvedValueOnce(senderResponse(senderTypes.slice(0, 1))).mockResolvedValueOnce(senderResponse());
    mockSenders(load);
    const vm = await openCenter(actorRights);
    vm.searchOptions = { ...vm.searchOptions, ...actors };
    await flushPromises();
    expect(vm.senderState).toBe('error');
    expect(vm.selectionParams().sender_type_ids).toBe('3,12');
    expect(wrapper.get('[data-testid="center-button-export-desktop"]').element.disabled).toBe(true);
    await vm.exportRegistry();
    await wrapper.get('.selection-summary button').trigger('click');
    await flushPromises();
    expect(vm.senderState).toBe('ready');
    expect(vm.senderChoicePending).toBe(true);
    expect(vm.selectionParams().sender_type_ids).toBe('3,12');
    await vm.openSelection();
    expect(previewSelection).not.toHaveBeenCalled();
    expect(downloadApplicationsRegistry).not.toHaveBeenCalled();
    await wrapper.get('.selection-summary button').trigger('click');
    await flushPromises();
    wrapper.getComponent({ name: 'SearchStub' }).vm.$emit('close');
    await flushPromises();
    await vm.exportRegistry();
    expect(previewSelection).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sender_type_ids: '3,12' }), expect.any(AbortSignal),
    );
  });

  it('отменяет загрузку при закрытии без выбора и игнорирует запоздалый ответ', async () => {
    const old = Promise.withResolvers();
    const load = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(senderResponse([]))
      .mockResolvedValueOnce(senderResponse());
    mockSenders(load);
    const vm = await openCenter(actorRights);
    vm.openSearchOptions();
    await vm.$nextTick();
    const modal = wrapper.getComponent({ name: 'SearchStub' });
    expect(modal.props('senderState')).toBe('loading');
    modal.vm.$emit('close');
    await vm.$nextTick();
    expect(load.mock.calls[0][0].signal.aborted).toBe(true);
    vm.openSearchOptions();
    await flushPromises();
    const current = wrapper.getComponent({ name: 'SearchStub' });
    expect(current.props('senderState')).toBe('error');
    current.vm.$emit('retry-senders');
    await flushPromises();
    old.resolve(senderResponse(senderTypes.slice(0, 1)));
    await flushPromises();
    expect(current.props()).toMatchObject({ senderTypes, senderState: 'ready' });
  });

  it('при смене пользователя отменяет запрос и очищает справочник отправителей', async () => {
    const old = Promise.withResolvers();
    const load = vi.fn().mockReturnValue(old.promise);
    mockSenders(load);
    const vm = await openCenter(actorRights);
    vm.currentUserId = 7;
    await flushPromises();
    vm.openSearchOptions();
    await vm.$nextTick();
    vm.currentUserId = 8;
    await flushPromises();
    expect(load.mock.calls[0][0].signal.aborted).toBe(true);
    old.resolve(senderResponse());
    await flushPromises();
    expect(vm.senderTypes).toEqual([]);
    expect(vm.senderState).toBe('idle');
    expect(vm.searchOptionsOpen).toBe(false);
  });

  it('при отзыве права закрывает предпросмотр и убирает только недоступную группу', async () => {
    mockSenders(async () => senderResponse());
    const vm = await openCenter(actorRights);
    vm.applySearchOptions({ ...vm.searchOptions, ...actors });
    await flushPromises();
    await vm.openSelection();
    expect(vm.selectionDialog.show).toBe(true);
    const rights = usePermissionsStore().effective;
    delete rights['page.admin.users'];
    await flushPromises();
    expect(vm.selectionDialog.show).toBe(false);
    expect(vm.senderTypes).toEqual([]);
    expect(vm.selectionParams()).toEqual({ party_types: 'Арендатор,Подрядчик' });
    rights['page.admin.users'] = { value: 'allow', source: 'role' };
    await flushPromises();
    expect(vm.searchOptions.sender).toEqual([]);
    expect(vm.searchOptions.either).toBe(false);
  });

  it('использует общий итог сервера, сохраняет пометку для проверки и не отбрасывает строки повторно', async () => {
    const vm = await openCenter(['center.archive']);
    vm.searchOptions = { ...vm.searchOptions, text: 'Ремонт' };
    vm.selectedOrganizationIds = [3];
    vm.applications = [{
      id: 11, sending_datetime: '2026-03-03T08:00:00Z', application_number: '001',
      is_read: true, matching_attachments: [first, second],
    }];
    vm.total = 45;
    await vm.$nextTick();
    expect(vm.buildApplicationsFilterParams()).toMatchObject({ archive: 'all', work_query: 'Ремонт' });
    expect(wrapper.get('.applications-day-label').text()).toBe('Заявок: 45');
    const row = wrapper.get('[data-testid="center-row-11"]');
    expect(row.get('.selection-type').text()).toContain('× 2');
    expect(row.findAll('.selection-match')).toHaveLength(2);
    expect(row.get('.selection-match small').text()).toBe(second.review_reason);
  });

  it('мобильная кнопка открывает те же условия и передаёт в выгрузку только отмеченные строки', async () => {
    const vm = await openCenter();
    vm.isMobileHeader = true;
    await vm.$nextTick();
    await wrapper.get('[data-testid="center-button-search-options"]').trigger('click');
    wrapper.getComponent({ name: 'SearchStub' }).vm.$emit('apply', { ...vm.searchOptions, text: 'Ремонт' });
    await flushPromises();
    await wrapper.get('[data-testid="center-button-export"]').trigger('click');
    await flushPromises();
    const dialog = wrapper.getComponent({ name: 'SelectionStub' });
    expect(dialog.props('rows')).toEqual([first, second]);
    dialog.vm.$emit('excel', { rows: [first], withStats: true });
    await flushPromises();
    const params = expect.objectContaining({ work_query: 'Ремонт' });
    expect(exportSelection).toHaveBeenCalledWith(params, 'v1', [first], true, expect.anything());
    dialog.vm.$emit('single', second);
    await flushPromises();
    expect(downloadSelectionBlanks).toHaveBeenCalledWith(params, 'v1', [second], expect.anything());
    dialog.vm.$emit('blanks', [first, second]);
    await flushPromises();
    expect(downloadSelectionBlanks).toHaveBeenLastCalledWith(params, 'v1', [first, second], expect.anything());
    dialog.vm.$emit('retry');
    await flushPromises();
    expect(previewSelection).toHaveBeenCalledTimes(2);
  });

  it('после сбоя даёт повторить загрузку типов без сброса остальных фильтров', async () => {
    listCenterAttachmentTypes.mockRejectedValueOnce(new Error('Ошибка загрузки'));
    const vm = await openCenter();
    vm.searchQuery = '123';
    await wrapper.get('.selection-summary button').trigger('click');
    await flushPromises();
    expect(listCenterAttachmentTypes).toHaveBeenCalledTimes(2);
    expect(vm.typeLoadFailed).toBe(false);
    expect(vm.attachmentTypeFilter.options.map(item => item.label)).toEqual(['Ввоз', 'Вывоз']);
    expect(vm.searchQuery).toBe('123');
  });

  it.each([true, false])('при прямом входе в архив запрашивает типы один раз с учётом права (%s)', async allowed => {
    await openCenter(allowed ? ['center.archive'] : [], { archive: 'true' });
    expect(listCenterAttachmentTypes).toHaveBeenCalledExactlyOnceWith(allowed, expect.any(AbortSignal));
  });

  it('выводит архивный тип после активных и передаёт его ID в список и выборку', async () => {
    listCenterAttachmentTypes.mockResolvedValue([archived, types[0]]);
    const vm = await openCenter(['center.archive', 'action.export.applications']);
    const dropdown = wrapper.findAllComponents({ name: 'BaseDropdown' })
      .find(item => item.attributes('data-testid') === 'center-filter-attachment-types');
    expect(dropdown.props('options')).toMatchObject([
      { value: 8, label: 'Ввоз' }, { value: 29, label: 'Вывоз · архивный' },
    ]);
    dropdown.vm.$emit('update:modelValue', [29]);
    await flushPromises();
    expect(vm.selectionHeading).toBe('Вывоз');
    dropdown.vm.$emit('update:modelValue', [8, 29]);
    await flushPromises();
    expect(dropdown.props('selectionText')).toBe('Ввоз и вывоз');
    expect(getApplicationsPaginated).toHaveBeenLastCalledWith(expect.objectContaining({ attachment_type_ids: '8,29' }));
    await wrapper.get('[data-testid="center-button-export-desktop"]').trigger('click');
    expect(previewSelection).toHaveBeenCalledWith(
      expect.objectContaining({ attachment_type_ids: '8,29', archive: 'false' }), expect.any(AbortSignal),
    );
  });

  it('при смене вкладки оставляет только доступные ID и не загружает список со скрытым фильтром', async () => {
    listCenterAttachmentTypes.mockResolvedValueOnce([types[0], archived]).mockResolvedValueOnce([types[0], archived])
      .mockResolvedValueOnce([types[0]]);
    const vm = await openCenter(['center.archive']);
    vm.selectedAttachmentTypes = [8, 29];
    for (const [mode, ids] of [['archive', [8, 29]], ['active', [8]]]) {
      getApplicationsPaginated.mockClear();
      vm.archiveMode = mode;
      await flushPromises();
      expect(listCenterAttachmentTypes).toHaveBeenLastCalledWith(mode === 'archive', expect.any(AbortSignal));
      expect(vm.selectedAttachmentTypes).toEqual(ids);
      expect(getApplicationsPaginated).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ archive: String(mode === 'archive'), attachment_type_ids: ids.join(',') }),
      );
    }
    expect(vm.attachmentTypeFilter.options.map(item => item.value)).toEqual([8]);
  });

  it('при ошибке новой вкладки оставляет активный выбор, а после повтора убирает недоступный ID', async () => {
    listCenterAttachmentTypes.mockResolvedValueOnce([types[0], archived])
      .mockRejectedValueOnce(new Error('Ошибка загрузки')).mockResolvedValueOnce([types[1]]);
    const vm = await openCenter(['center.archive']);
    vm.selectedAttachmentTypes = [8, 29];
    vm.archiveMode = 'archive';
    await flushPromises();
    expect(vm.attachmentTypeFilter.options.map(item => item.value)).toEqual([8]);
    expect(vm.selectedAttachmentTypes).toEqual([8]);
    expect(getApplicationsPaginated).toHaveBeenLastCalledWith(
      expect.objectContaining({ archive: 'true', attachment_type_ids: '8' }),
    );
    await wrapper.get('.selection-summary button').trigger('click');
    await flushPromises();
    expect(listCenterAttachmentTypes).toHaveBeenLastCalledWith(true, expect.any(AbortSignal));
    expect(vm.typeLoadFailed).toBe(false);
    expect(vm.selectedAttachmentTypes).toEqual([]);
    expect(vm.buildApplicationsFilterParams()).not.toHaveProperty('attachment_type_ids');
    expect(getApplicationsPaginated.mock.lastCall[0]).not.toHaveProperty('attachment_type_ids');
  });

  it.each([
    ['центр на компьютере', false, 'center-button-export-desktop'],
    ['центр на телефоне', true, 'center-button-export'],
  ])('не выгружает реестр вместо выборки до сверки архивного типа — %s', async (_, mobile, testId) => {
    const pending = Promise.withResolvers();
    listCenterAttachmentTypes.mockResolvedValueOnce([types[0], archived]).mockReturnValueOnce(pending.promise);
    const vm = await openCenter(['center.archive', 'action.export.applications']);
    vm.isMobileHeader = mobile;
    vm.selectedAttachmentTypes = [29];
    vm.archiveMode = 'archive';
    await flushPromises();
    const button = () => wrapper.get('[data-testid="' + testId + '"]');
    expect(button().element.disabled).toBe(true);
    await vm.exportRegistry();
    expect(downloadApplicationsRegistry).not.toHaveBeenCalled();
    expect(previewSelection).not.toHaveBeenCalled();

    pending.resolve([types[0], archived]);
    await flushPromises();
    expect(button().element.disabled).toBe(false);
    await button().trigger('click');
    expect(previewSelection).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ archive: 'true', attachment_type_ids: '29' }), expect.any(AbortSignal),
    );
    expect(downloadApplicationsRegistry).not.toHaveBeenCalled();
  });

  it('при ошибке сверки не сужает выгрузку до активного типа, повтор восстанавливает оба ID', async () => {
    listCenterAttachmentTypes.mockResolvedValueOnce([types[0], archived])
      .mockRejectedValueOnce(new Error('Ошибка загрузки')).mockResolvedValueOnce([types[0], archived]);
    const vm = await openCenter(['center.archive', 'action.export.applications']);
    vm.selectedAttachmentTypes = [8, 29];
    vm.archiveMode = 'archive';
    await flushPromises();
    expect(vm.selectedAttachmentTypes).toEqual([8]);
    expect(wrapper.get('[data-testid="center-button-export-desktop"]').element.disabled).toBe(true);
    expect(vm.exportTitle).toBe('Выгрузка недоступна. Уточните выбор вложений');
    await vm.exportRegistry();
    expect(previewSelection).not.toHaveBeenCalled();
    expect(downloadApplicationsRegistry).not.toHaveBeenCalled();
    const retry = wrapper.get('.selection-summary button');
    expect(retry.text()).toContain('Повторить');
    await retry.trigger('click');
    await flushPromises();
    expect(vm.selectedAttachmentTypes).toEqual([8, 29]);
    await wrapper.get('[data-testid="center-button-export-desktop"]').trigger('click');
    expect(previewSelection).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ archive: 'true', attachment_type_ids: '8,29' }), expect.any(AbortSignal),
    );
    expect(downloadApplicationsRegistry).not.toHaveBeenCalled();
  });

  it('исчезновение единственного типа не переключает выгрузку на полный реестр', async () => {
    listCenterAttachmentTypes.mockResolvedValueOnce([types[0], archived]).mockResolvedValueOnce([types[0]]);
    const vm = await openCenter(['center.archive', 'action.export.applications']);
    vm.selectedAttachmentTypes = [29];
    vm.archiveMode = 'archive';
    await flushPromises();
    expect(vm.typeLoadFailed).toBe(false);
    expect(vm.selectedAttachmentTypes).toEqual([]);
    expect(wrapper.get('[data-testid="center-button-export-desktop"]').element.disabled).toBe(true);
    expect(vm.exportTitle).toBe('Выгрузка недоступна. Уточните выбор вложений');
    await vm.exportRegistry();
    expect(downloadApplicationsRegistry).not.toHaveBeenCalled();
    expect(previewSelection).not.toHaveBeenCalled();

    vm.setMultiFilter('selectedAttachmentTypes', [8]);
    await flushPromises();
    await wrapper.get('[data-testid="center-button-export-desktop"]').trigger('click');
    expect(previewSelection).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ archive: 'true', attachment_type_ids: '8' }), expect.any(AbortSignal),
    );
    expect(downloadApplicationsRegistry).not.toHaveBeenCalled();
  });

  it('пока вкладка загружается, новый выбор важнее прежнего архивного типа', async () => {
    listCenterAttachmentTypes.mockResolvedValueOnce([types[0], archived]);
    const vm = await openCenter(['center.archive']);
    vm.selectedAttachmentTypes = [29];
    const pending = Promise.withResolvers();
    listCenterAttachmentTypes.mockReturnValueOnce(pending.promise);
    vm.archiveMode = 'archive';
    await flushPromises();
    expect(vm.attachmentTypeFilter.options.map(item => item.value)).toEqual([8]);
    vm.setMultiFilter('selectedAttachmentTypes', [8]);
    pending.resolve([types[0], archived]);
    await flushPromises();
    expect(vm.selectedAttachmentTypes).toEqual([8]);
    expect(getApplicationsPaginated).toHaveBeenLastCalledWith(
      expect.objectContaining({ archive: 'true', attachment_type_ids: '8' }),
    );
  });

  it.each(['ответ', 'ошибка'])('после возврата из архива запоздалый результат не меняет типы — %s', async late => {
    const vm = await openCenter(['center.archive']);
    const pending = Promise.withResolvers();
    listCenterAttachmentTypes.mockReturnValueOnce(pending.promise);
    vm.archiveMode = 'archive';
    await flushPromises();
    expect(listCenterAttachmentTypes).toHaveBeenLastCalledWith(true, expect.any(AbortSignal));
    const signal = listCenterAttachmentTypes.mock.lastCall[1];
    vm.archiveMode = 'active';
    await flushPromises();
    expect(signal.aborted).toBe(true);
    expect(listCenterAttachmentTypes).toHaveBeenLastCalledWith(false, expect.any(AbortSignal));
    if (late === 'ответ') pending.resolve([archived]);
    else pending.reject(new Error('Ошибка прошлого запроса'));
    await flushPromises();
    expect(vm.typeLoadFailed).toBe(false);
    expect(vm.attachmentTypeFilter.options.map(item => item.value)).toEqual([8, 9]);
  });

  it.each(['accept', 'approve'])('начало и завершение обучения %s без перехода не смешивают типы', async activeTourKey => {
    const demo = [{ id: 41, display_name: 'Учебный бланк', is_active: true }];
    const late = Promise.withResolvers();
    listCenterAttachmentTypes.mockResolvedValueOnce([types[0], archived]).mockResolvedValueOnce(demo)
      .mockReturnValueOnce(late.promise).mockResolvedValueOnce([types[1]]);
    const vm = await openCenter();
    vm.selectedAttachmentTypes = [29];
    await vm.openSelection();
    expect(vm.selectionDialog.show).toBe(true);

    vm.onboardingStore.$patch({ activeTourKey, isActive: true });
    await flushPromises();
    expect(vm.selectionDialog.show).toBe(false);
    expect(vm.selectedAttachmentTypes).toEqual([]);
    expect(vm.attachmentTypeFilter.options.map(item => item.value)).toEqual([41]);
    vm.selectedAttachmentTypes = [41];
    const pending = vm.loadCenterTypes();
    const signal = listCenterAttachmentTypes.mock.lastCall[1];
    vm.onboardingStore.isActive = false;
    await flushPromises();
    expect(signal.aborted).toBe(true);
    expect(vm.selectedAttachmentTypes).toEqual([]);
    expect(vm.attachmentTypeFilter.options.map(item => item.value)).toEqual([9]);
    late.resolve(demo);
    await pending;
    expect(vm.attachmentTypeFilter.options.map(item => item.value)).toEqual([9]);
    expect(vm.buildApplicationsFilterParams()).not.toHaveProperty('attachment_type_ids');
  });

  it('при смене пользователя закрывает выборку и не возвращает доступные предшественнику типы', async () => {
    listCenterAttachmentTypes.mockResolvedValueOnce([types[0], archived]);
    const vm = await openCenter();
    vm.currentUserId = 7;
    await flushPromises();
    vm.selectedAttachmentTypes = [29];
    await vm.openSelection();
    expect(vm.selectionDialog.show).toBe(true);
    const previous = Promise.withResolvers();
    const next = Promise.withResolvers();
    listCenterAttachmentTypes.mockReturnValueOnce(previous.promise).mockReturnValueOnce(next.promise);
    const reload = vm.loadCenterTypes();
    vm.currentUserId = 8;
    await flushPromises();
    expect(vm.selectionDialog.show).toBe(false);
    expect(vm.selectedAttachmentTypes).toEqual([]);
    expect(vm.attachmentTypeFilter.options).toEqual([]);
    next.resolve([types[1]]);
    await flushPromises();
    previous.resolve([archived]);
    await reload;
    expect(vm.attachmentTypeFilter.options.map(item => item.value)).toEqual([9]);
    expect(vm.buildApplicationsFilterParams()).not.toHaveProperty('attachment_type_ids');
  });
});
