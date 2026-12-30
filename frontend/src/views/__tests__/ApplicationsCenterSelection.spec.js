import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ApplicationsCenter from '../ApplicationsCenter.vue';
import { useAuthStore } from '@/stores/auth';
import { usePermissionsStore } from '@/stores/permissions';
import { listAttachments } from '@/api/attachments';
import { downloadApplicationsRegistry, getApplicationsPaginated } from '@/api/applications';
import { downloadSelectionBlanks, exportSelection, previewSelection } from '@/api/applicationSelection';

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn(async () => ({ ok: false, json: async () => ({}), text: async () => '' })),
}));
vi.mock('@/api/attachments', () => ({ listAttachments: vi.fn() }));
vi.mock('@/api/applications', () => ({
  getApplicationsPaginated: vi.fn(), getApplicationById: vi.fn(), downloadApplicationsRegistry: vi.fn(),
}));
vi.mock('@/api/applicationSelection', () => ({
  previewSelection: vi.fn(), exportSelection: vi.fn(), downloadSelectionBlanks: vi.fn(),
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
    name: 'SearchStub', props: ['show', 'value', 'canParty', 'canSender'], emits: ['apply', 'close'],
    template: '<section />',
  },
  ApplicationSelectionModal: {
    name: 'SelectionStub', props: ['show', 'rows', 'busy', 'loading', 'error', 'title', 'subtitle'],
    emits: ['retry', 'close', 'single', 'excel', 'blanks'], template: '<section />',
  },
};

const first = { attachment_id: 31, application_id: 11, type_name: 'Работы', work_name: 'Ремонт', review: false };
const second = { ...first, attachment_id: 32, review: true, work_name: 'Осмотр', review_reason: 'Тип организации не указан' };
const types = [{ id: 8, display_name: 'Ввоз' }, { id: 9, display_name: 'Вывоз' }];
let wrapper;

async function openCenter(rights = ['action.export.applications']) {
  const permissions = usePermissionsStore();
  permissions.mode = 'normal';
  permissions.effective = Object.fromEntries(['page.center', ...rights].map(key => [key, { value: 'allow', source: 'role' }]));
  wrapper = mount({
    ...ApplicationsCenter,
    components: { ...ApplicationsCenter.components, ...dialogs },
  }, {
    global: {
      stubs,
      mocks: { $route: { query: {} }, $router: { push: vi.fn(), replace: vi.fn().mockResolvedValue(undefined) } },
    },
  });
  await flushPromises();
  return wrapper.vm;
}

describe('Центр заявок — дополнительные условия и выбор вложений', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
    useAuthStore().token = 'test-token';
    listAttachments.mockResolvedValue(types);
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
    options.vm.$emit('apply', { ...vm.searchOptions, text: 'Ремонт' });
    await flushPromises();
    expect(vm.searchOptionsOpen).toBe(false);
    expect(vm.buildApplicationsFilterParams()).toMatchObject({ work_query: 'Ремонт', archive: 'false' });
    expect(wrapper.find('[data-testid="center-button-export-desktop"]').exists()).toBe(right === 'action.export.applications');
    await wrapper.get('[data-testid="center-button-reset-filters"]').trigger('click');
    expect(vm.buildApplicationsFilterParams()).not.toHaveProperty('work_query');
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
    listAttachments.mockRejectedValueOnce(new Error('Ошибка загрузки'));
    const vm = await openCenter();
    vm.searchQuery = '123';
    await wrapper.get('.selection-summary button').trigger('click');
    await flushPromises();
    expect(listAttachments).toHaveBeenCalledTimes(2);
    expect(vm.typeLoadFailed).toBe(false);
    expect(vm.attachmentTypeFilter.options.map(item => item.label)).toEqual(['Ввоз', 'Вывоз']);
    expect(vm.searchQuery).toBe('123');
  });
});
