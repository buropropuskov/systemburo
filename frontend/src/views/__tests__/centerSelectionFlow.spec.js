import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import ApplicationsCenter from '../ApplicationsCenter.vue';
import selection from '../applicationsCenter/selection';
import { previewSelection, exportSelection, downloadSelectionBlanks } from '@/api/applicationSelection';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/api/applicationSelection', () => ({
  listCenterAttachmentTypes: vi.fn().mockResolvedValue([4, 5, 9].map(id => ({ id, name: 'Тип ' + id, is_active: true }))),
  previewSelection: vi.fn(), exportSelection: vi.fn(), downloadSelectionBlanks: vi.fn(),
}));
vi.mock('@/utils/notificationSound', () => ({ playPreset: vi.fn(), SOUND_PRESETS: [] }));

const row = { application_id: 8, attachment_id: 31, has_template: true };
const initial = { rows: [row], revision: 'v1' };
const updated = { rows: [{ ...row, attachment_id: 32 }], revision: 'v2' };
const can = vi.fn();
let wrapper;
let vm;

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  can.mockReset().mockReturnValue(true);
  previewSelection.mockReset().mockResolvedValue(initial);
  exportSelection.mockReset().mockResolvedValue(undefined);
  downloadSelectionBlanks.mockReset().mockResolvedValue(1);
  // Реальные методы центра и mixin, без загрузки таблицы и фонового опроса.
  wrapper = mount({
    mixins: [selection],
    render: () => null,
    data: () => ({
      currentUserId: 7,
      selectedTags: [],
      organizations: [],
      selectedOrganizationIds: [17],
      selectedCompanyIds: [],
      selectedUnloadPlaceIds: [],
      selectedPassageTableIds: [],
      selectedConfirmations: [],
      selectedApplicationStatuses: [],
      archiveMode: 'active',
    }),
    methods: {
      can,
      buildApplicationsFilterParams: ApplicationsCenter.methods.buildApplicationsFilterParams,
      exportRegistry: ApplicationsCenter.methods.exportRegistry,
    },
  });
  vm = wrapper.vm;
  vm.selectedAttachmentTypes = [4, 9];
});

afterEach(() => wrapper.unmount());

describe('Центр заявок — выбор вложений для выгрузки', () => {
  it.each([
    [true, 'either', 'bureau', 'all'],
    [false, 'both', 'renter', 'any'],
  ])('передаёт условия отбора и сохраняет их при повторной сверке и выгрузке (%s, %s)', async (either, logic, sender, mode) => {
    vm.selectedTags = ['новая', 'дополнение'];
    vm.searchOptions = { text: 'монтаж', exact: true, all: mode === 'all', party: true, sender, either };
    const expected = {
      organization_ids: '17', archive: 'false',
      attachment_type_ids: '4,9', tags: 'новая,дополнение',
      work_query: 'монтаж', work_mode: mode, work_exact: 'true',
      tenant_party: 'renter', sender_kind: sender, tenant_logic: logic,
    };
    await vm.exportRegistry();
    expect(previewSelection).toHaveBeenCalledWith(expected, expect.any(AbortSignal));

    vm.selectedTags.push('изменение');
    vm.selectedAttachmentTypes.splice(0, 1);
    vm.selectedOrganizationIds.push(18);
    vm.searchOptions.text = 'другая работа';
    await vm.reloadSelection();
    expect(previewSelection).toHaveBeenNthCalledWith(2, expected, expect.any(AbortSignal));
    await vm.selectionExcel({ rows: [row], withStats: false });
    await vm.selectionBlanks([row]);
    expect(exportSelection).toHaveBeenCalledWith(expected, 'v1', [row], false, expect.any(AbortSignal));
    expect(downloadSelectionBlanks).toHaveBeenCalledWith(expected, 'v1', [row], expect.any(AbortSignal));
  });

  it('не задаёт связь условий при выборе только отправителя или только стороны', () => {
    vm.searchOptions = { sender: 'bureau', either: true };
    expect(vm.selectionParams()).toEqual({ attachment_type_ids: '4,9', sender_kind: 'bureau' });
    vm.searchOptions = { party: true, either: true };
    expect(vm.selectionParams()).toEqual({ attachment_type_ids: '4,9', tenant_party: 'renter' });
  });

  it('фиксирует оба списка при открытии и повторяет тот же отбор в Excel и ZIP', async () => {
    vm.senderState = 'ready';
    vm.senderTypes = [{ id: 2, name: 'Подрядчик' }, { id: 5, name: 'Отдел снабжения' }];
    vm.searchOptions = { ...vm.searchOptions, party: ['Компания', 'Отдел'], sender: [2, 5] };
    const expected = {
      organization_ids: '17', archive: 'false', attachment_type_ids: '4,9',
      party_types: 'Компания,Отдел', sender_type_ids: '2,5', tenant_logic: 'both',
    };
    await vm.exportRegistry();
    expect(previewSelection).toHaveBeenCalledWith(expected, expect.any(AbortSignal));
    vm.searchOptions.party.pop();
    vm.searchOptions.sender.splice(0, 1);
    await vm.reloadSelection();
    expect(previewSelection).toHaveBeenNthCalledWith(2, expected, expect.any(AbortSignal));
    await vm.selectionExcel({ rows: [row], withStats: true });
    await vm.selectionBlanks([row]);
    expect(exportSelection).toHaveBeenCalledWith(expected, 'v1', [row], true, expect.any(AbortSignal));
    expect(downloadSelectionBlanks).toHaveBeenCalledWith(expected, 'v1', [row], expect.any(AbortSignal));
  });

  it('не добавляет пустые списки и связь условий при одной выбранной группе', () => {
    vm.selectedAttachmentTypes = [];
    vm.searchOptions = { party: [], sender: [12], either: true };
    expect(vm.selectionParams()).toEqual({ sender_type_ids: '12' });
    vm.searchOptions = { party: ['Организация'], sender: [], either: true };
    expect(vm.selectionParams()).toEqual({ party_types: 'Организация' });
    vm.searchOptions = { party: [], sender: [], either: true };
    expect(vm.selectionParams()).toEqual({});
    expect(vm.selectionActive).toBe(false);
  });

  it('закрытие отменяет запрос, запоздалый результат не заменяет повторно открытый список', async () => {
    const old = deferred();
    previewSelection.mockReturnValueOnce(old.promise).mockResolvedValueOnce(updated);
    const pending = vm.openSelection();
    const signal = previewSelection.mock.calls[0][1];
    expect(vm.selectionDialog.loading).toBe(true);
    vm.closeSelection();
    expect(signal.aborted).toBe(true);
    expect(vm.selectionDialog.show).toBe(false);
    vm.selectedAttachmentTypes = [5];
    await vm.openSelection();
    old.resolve(initial);
    await pending;
    expect(vm.selectionDialog).toMatchObject({
      show: true, loading: false, error: '', ...updated, params: { attachment_type_ids: '5' },
    });
  });

  it('при подготовке файла не запускает повторную выгрузку, скачивание или обновление', async () => {
    const save = deferred();
    exportSelection.mockReturnValueOnce(save.promise);
    await vm.openSelection();
    const pending = vm.selectionExcel({ rows: [row], withStats: true });
    expect(vm.selectionDialog.busy).toBe(true);
    await vm.selectionExcel({ rows: [row], withStats: true });
    await vm.selectionSingle(row);
    await vm.reloadSelection();
    expect(exportSelection).toHaveBeenCalledOnce();
    expect(downloadSelectionBlanks).not.toHaveBeenCalled();
    expect(previewSelection).toHaveBeenCalledOnce();
    save.resolve();
    await pending;
    expect(vm.selectionDialog.busy).toBe(false);
  });

  it.each(['реестр', 'бланк'])('после 409 показывает ошибку и позволяет сверить список заново — %s', async mode => {
    const conflict = Object.assign(new Error('Обновите список вложений.'), { status: 409 });
    const registry = mode === 'реестр';
    const request = registry ? exportSelection : downloadSelectionBlanks;
    request.mockRejectedValueOnce(conflict);
    await vm.openSelection();
    if (registry) await vm.selectionExcel({ rows: [row], withStats: true });
    else await vm.selectionSingle(row);
    expect(vm.selectionDialog).toMatchObject({ show: true, error: conflict.message, busy: false });
    expect(request).toHaveBeenCalledOnce();
    previewSelection.mockResolvedValueOnce(updated);
    const refresh = vm.reloadSelection();
    expect(vm.selectionDialog).toMatchObject({ error: '', loading: true, revision: '', rows: [] });
    await vm.selectionSingle(row);
    expect(downloadSelectionBlanks).toHaveBeenCalledTimes(registry ? 0 : 1);
    await refresh;
    expect(vm.selectionDialog).toMatchObject({ ...updated, busy: false, loading: false, error: '' });
    await vm.selectionSingle(updated.rows[0]);
    expect(downloadSelectionBlanks).toHaveBeenLastCalledWith(vm.selectionDialog.params, 'v2', updated.rows, expect.any(AbortSignal));
  });

  it('без права экспорта не открывает окно и не отправляет запросов', async () => {
    can.mockReturnValue(false);
    await vm.exportRegistry();
    await vm.selectionSingle(row);
    expect(can).toHaveBeenCalledWith('action.export.applications');
    expect(vm.selectionDialog.show).toBe(false);
    expect(previewSelection).not.toHaveBeenCalled();
    expect(exportSelection).not.toHaveBeenCalled();
    expect(downloadSelectionBlanks).not.toHaveBeenCalled();
  });
});
