import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { apiRequest, apiRequestRaw } from '@/api/client';
import { usePermissionsStore } from '@/stores/permissions';
import { useUiStore } from '@/stores/ui';
import EmployeeView from '../EmployeeView.vue';
import CarsView from '../CarsView.vue';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn(), apiRequestRaw: vi.fn() }));

const response = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });
const page = (id, total = 1) => response({
  success: true,
  data: id ? [{ id, user_id: 1, number: 'A' + id, last_name: 'Тест-' + id }] : [],
  meta: { total },
});
const forbidden = () => response({ success: false, error: 'Доступ запрещён' }, 403);
const allow = { value: 'allow', source: 'role' };
const stubs = {
  teleport: true, SearchComponent: true, RefreshButton: true, LoaderSpinner: true, StatusBadge: true,
  EmployeeEditModal: true, EmployeeDetailsModal: true, VehicleDetailsModal: true, ApplicationDetail: true,
  RegistryLogModal: true, OpenPassagesModal: true, BaseModal: true, ConfirmationModal: true,
};

describe.each([
  ['employees', EmployeeView, 'Employees', 'employee', 'detailsEmployee'],
  ['cars', CarsView, 'Cars', 'car', 'detailsCar'],
])('%s — доступ к записям', (entity, component, name, kind, details) => {
  const key = 'entity.' + entity + '.read';
  const rows = entity + 'Data';
  const row = '.' + kind + '-row';
  const total = entity + 'Total';
  const reload = 'fetch' + name;
  const append = 'loadMore' + name + 'List';
  const build = 'build' + name + 'Page';
  let perms, wrapper, router;

  beforeEach(() => {
    setActivePinia(createPinia());
    perms = usePermissionsStore();
    perms.loaded = true;
    perms.effective = { [key]: allow, ['entity.' + entity + '.write']: allow, ['entity.' + entity + '.delete']: allow };
    vi.spyOn(perms, 'fetchPermissions').mockResolvedValue(undefined);
    apiRequest.mockReset().mockImplementation(async path => response(path.endsWith('/ownership-info') ? { user_id: 1 } : []));
    apiRequestRaw.mockReset().mockResolvedValue(page(1, 2));
    router = { replace: vi.fn().mockResolvedValue(undefined), push: vi.fn() };
  });
  afterEach(() => { wrapper?.unmount(); vi.restoreAllMocks(); });

  async function render(query = {}, overrides = {}) {
    wrapper = mount(component, { global: { stubs: { ...stubs, ...overrides }, mocks: { $route: { query }, $router: router } } });
    await flushPromises();
    return wrapper.vm;
  }

  function expectBlocked() {
    expect(wrapper.get('[role="status"]').text()).toBe('Нет доступа к записям');
    expect(wrapper.find('h2').exists()).toBe(true);
    expect(wrapper.find(row).exists()).toBe(false);
    expect(wrapper.find('[data-testid="ob-' + entity + '-filters"]').exists()).toBe(false);
    expect(wrapper.find('.list-error-state').exists()).toBe(false);
    expect(wrapper.vm[rows]).toEqual([]);
    expect(wrapper.vm[total]).toBe(0);
    expect(wrapper.vm[details]).toBeNull();
    expect(wrapper.vm.loading).toBe(false);
    expect(router.push).not.toHaveBeenCalled();
  }

  it('без чтения сохраняет заголовок, не запрашивает список, данные карточки и справочники', async () => {
    delete perms.effective[key];
    const vm = await render({ open: '1', q: 'Тест' });
    await vm[reload]();
    await vm.openFromSearchLink();
    expectBlocked();
    expect(apiRequestRaw).not.toHaveBeenCalled();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('не скрывает независимую сводку проходов у администратора', async () => {
    perms.mode = 'admin';
    perms.denied = new Set([key]);
    await render();
    expectBlocked();
    expect(wrapper.find('[data-testid="open-passages-button"]').exists()).toBe(true);
    expect(apiRequestRaw).not.toHaveBeenCalled();
  });

  it('обновление режима и личного запрета в одном ответе не запускает временно разрешённую загрузку', async () => {
    delete perms.effective[key];
    await render();
    perms.mode = 'admin';
    perms.denied = new Set([key]);
    await flushPromises();
    expectBlocked();
    expect(apiRequestRaw).not.toHaveBeenCalled();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('после отзыва во время инициализации не продолжает загрузку списка', async () => {
    let finish;
    apiRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const vm = await render();
    delete perms.effective[key];
    finish(response({ user_id: 1 }));
    await flushPromises();
    expectBlocked();
    expect(vm.ownershipInfo).toBeNull();
    expect(apiRequestRaw).not.toHaveBeenCalled();
  });

  it('при отзыве очищает строки, карточки и формы, при возврате запрашивает первую страницу', async () => {
    const vm = await render();
    await wrapper.get(row).trigger('click');
    expect(vm[details].id).toBe(1);
    const editing = kind === 'car' ? 'editingCar' : 'editingEmployee';
    vm[editing] = vm[rows][0];
    vm.showModal = vm.showRegistryLog = true;
    vm.handleOpenApplication(2);
    if (kind === 'car') vm.openDeleteCarConfirmation(vm[rows][0]);
    else vm.deleteEmployee(vm[rows][0]);
    delete perms.effective[key];
    await flushPromises();
    expectBlocked();
    expect(vm.showModal || vm.showRegistryLog || vm.showApplicationDetail).toBe(false);
    expect(vm.selectedApplication).toBeNull();
    expect(vm[editing]).toBeNull();
    if (kind === 'car') expect(vm.carToDelete).toBeNull();
    else expect(useUiStore().confirmState).toBeNull();
    apiRequestRaw.mockResolvedValue(page(3));
    perms.effective[key] = allow;
    await flushPromises();
    expect(vm[rows].map(item => item.id)).toEqual([3]);
    expect(apiRequestRaw).toHaveBeenLastCalledWith('/unique-' + entity + '?filter_type=user&page=1&per_page=30');
    expect(wrapper.find(row).exists()).toBe(true);
  });

  it('первичный 403 не вызывает второй запрос по open', async () => {
    apiRequestRaw.mockResolvedValue(forbidden());
    await render({ open: '7' });
    expectBlocked();
    expect(apiRequestRaw).toHaveBeenCalledTimes(1);
    expect(perms.fetchPermissions).toHaveBeenCalledWith(true);
  });

  it('смена режима перечитывает маски полей даже при совпадающем наборе разрешений', async () => {
    for (const scope of ['organization', 'company', 'all_system']) perms.effective['section.registry.' + scope] = allow;
    perms.effective['detail.documents'] = allow;
    perms.mode = 'admin';
    apiRequest.mockImplementation(async path => response(path.endsWith('/ownership-info')
      ? { user_id: 1, can_manage_all: perms.mode === 'admin' } : []));
    apiRequestRaw.mockResolvedValueOnce(response({ success: true, data: [{ id: 1, user_id: 2, user_name: 'fixture' }], meta: { total: 1 } }));
    const vm = await render();
    await wrapper.get(row).trigger('click');
    expect(vm[details].user_name).toBe('fixture');
    expect(vm.canManageAllEntities).toBe(true);
    perms.mode = 'normal';
    expect(vm[details]).toBeNull();
    expect(vm[rows]).toEqual([]);
    expect(vm.canManageAllEntities).toBe(false);
    await flushPromises();
    expect(apiRequestRaw).toHaveBeenCalledTimes(2);
    expect(vm[rows][0].user_name).toBeUndefined();
    expect(vm.canManageAllEntities).toBe(false);
  });

  it.each(['write', 'delete'])('отзыв только %s не сбрасывает остальные доступные действия и данные', async action => {
    const vm = await render();
    await wrapper.get(row).trigger('click');
    const record = vm[rows][0];
    if (kind === 'car') {
      vm.editCar(record);
      vm.openDeleteCarConfirmation(record);
    } else {
      vm.editEmployee(record);
      vm.deleteEmployee(record);
    }
    const editing = kind === 'car' ? 'editingCar' : 'editingEmployee';
    const deleting = () => kind === 'car' ? vm.carToDelete : useUiStore().confirmState;
    expect(vm.showModal).toBe(true);
    expect(deleting()).toBeTruthy();
    delete perms.effective['entity.' + entity + '.' + action];
    await flushPromises();
    expect(vm.showModal).toBe(action !== 'write');
    expect(vm[editing]).toBe(action === 'write' ? null : record);
    expect(Boolean(deleting())).toBe(action !== 'delete');
    if (kind === 'car' && action === 'write') expect(vm.originalCarData).toBeNull();
    expect(vm[details].id).toBe(record.id);
    expect(vm[rows]).toEqual([record]);
    expect(wrapper.find(row).exists()).toBe(true);
    expect(apiRequestRaw).toHaveBeenCalledTimes(1);
  });

  if (kind === 'employee') {
    it('отзыв detail.documents очищает старый редактор и карточку, затем применяется серверная маска каждой записи', async () => {
      perms.effective['detail.documents'] = allow;
      perms.effective['section.registry.organization'] = allow;
      apiRequest.mockImplementation(async path => response(path.endsWith('/ownership-info')
        ? { user_id: 1, organization_id: 5, has_organization: true } : []));
      const other = { id: 4, user_id: 2, organization_id: 5, documents_hidden: false, passport_series_number: 'DOC-OTHER' };
      const owner = { id: 9, user_id: 1, documents_hidden: false, passport_series_number: 'DOC-OWN' };
      const records = first => response({ success: true, data: [first, owner], meta: { total: 2 } });
      apiRequestRaw.mockResolvedValueOnce(records(other));
      const vm = await render({}, { EmployeeEditModal: false });
      const editor = vm.$refs.employeeEditor;
      vm.openEmployeeDetails(vm.employeesData[0]);
      vm.editEmployee(vm.employeesData[0]);
      await vm.$nextTick();
      expect(vm.detailsEmployee.passport_series_number).toBe('DOC-OTHER');
      expect(editor.passportSeriesNumber).toBe('DOC-OTHER');
      apiRequestRaw.mockResolvedValueOnce(records({ ...other, documents_hidden: true, passport_series_number: null }));
      delete perms.effective['detail.documents'];
      expect(vm.employeesData).toEqual([]);
      expect(vm.detailsEmployee).toBeNull();
      expect(vm.editingEmployee).toBeNull();
      expect(editor.originalEmployeeData).toBeNull();
      expect(editor.passportSeriesNumber).toBe('');
      await flushPromises();
      expect(apiRequestRaw).toHaveBeenCalledTimes(2);
      vm.openEmployeeDetails(vm.employeesData[0]);
      vm.editEmployee(vm.employeesData[0]);
      await vm.$nextTick();
      expect(vm.detailsEmployee.documents_hidden).toBe(true);
      expect(vm.detailsEmployee.passport_series_number).toBeNull();
      expect(editor.documentsHidden).toBe(true);
      vm.closeModal();
      await vm.$nextTick();
      vm.openEmployeeDetails(vm.employeesData[1]);
      vm.editEmployee(vm.employeesData[1]);
      await vm.$nextTick();
      expect(vm.detailsEmployee.documents_hidden).toBe(false);
      expect(vm.detailsEmployee.passport_series_number).toBe('DOC-OWN');
      expect(editor.documentsHidden).toBe(false);
      expect(editor.passportSeriesNumber).toBe('DOC-OWN');
    });
  } else {
    it('изменение detail.documents не затрагивает автомобили', async () => {
      perms.effective['detail.documents'] = allow;
      const vm = await render();
      await wrapper.get(row).trigger('click');
      delete perms.effective['detail.documents'];
      await flushPromises();
      expect(vm.detailsCar.id).toBe(1);
      expect(apiRequestRaw).toHaveBeenCalledTimes(1);
    });
  }

  it('403 при догрузке очищает предыдущую страницу и отменяет ручной повтор', async () => {
    const vm = await render();
    await wrapper.get(row).trigger('click');
    apiRequestRaw.mockResolvedValue(forbidden());
    await vm[append](vm[build]);
    await flushPromises();
    expectBlocked();
    await vm['retry' + name + 'List']();
    expect(apiRequestRaw).toHaveBeenCalledTimes(2);
  });

  it('403 без тела ответа также очищает прежние строки', async () => {
    const vm = await render();
    apiRequestRaw.mockResolvedValue({ ok: false, status: 403 });
    await vm[append](vm[build]);
    await flushPromises();
    expectBlocked();
  });

  it('403 после отзыва области возвращает к личным строкам при сохранённом чтении', async () => {
    perms.effective['section.registry.organization'] = allow;
    const vm = await render();
    apiRequestRaw.mockResolvedValueOnce(forbidden()).mockResolvedValue(page(3));
    perms.fetchPermissions.mockImplementation(async () => { delete perms.effective['section.registry.organization']; });
    vm.switchFilter('organization');
    await flushPromises();
    expect(vm.currentFilter).toBe('user');
    expect(vm[rows].map(item => item.id)).toEqual([3]);
    expect(apiRequestRaw).toHaveBeenLastCalledWith('/unique-' + entity + '?filter_type=user&page=1&per_page=30');
    expect(apiRequestRaw).toHaveBeenCalledTimes(3);
  });

  it('403 отдельного запроса поиска тоже убирает ранее загруженные строки', async () => {
    apiRequestRaw.mockResolvedValueOnce(page(1)).mockResolvedValueOnce(forbidden());
    await render({ open: '7' });
    expect(apiRequestRaw).toHaveBeenCalledTimes(2);
    expectBlocked();
  });

  it.each([page(2), forbidden()])('игнорирует ответ догрузки из прежнего набора прав', async result => {
    const vm = await render();
    let finish;
    apiRequestRaw.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = vm[append](vm[build]);
    delete perms.effective[key];
    apiRequestRaw.mockResolvedValue(page(3));
    perms.effective[key] = allow;
    await flushPromises();
    finish(result);
    await pending;
    expect(vm[rows].map(item => item.id)).toEqual([3]);
    expect(vm[total]).toBe(1);
    expect(perms.fetchPermissions).not.toHaveBeenCalled();
  });

  it('запоздалый результат поиска не открывает старую карточку после возврата чтения', async () => {
    let finish;
    apiRequestRaw.mockResolvedValueOnce(page(1)).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const vm = await render({ open: '7' });
    delete perms.effective[key];
    apiRequestRaw.mockResolvedValue(page(3));
    perms.effective[key] = allow;
    await flushPromises();
    finish(page(7));
    await flushPromises();
    expect(vm[details]).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    expect(vm[rows].map(item => item.id)).toEqual([3]);
  });
});
