import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { h } from 'vue';
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils';
import { apiRequest } from '@/api/client';
import CreateApplication from '@/components/CreateApplication/CreateApplication.vue';
import VehicleForm from '@/components/CreateApplication/VehicleForm.vue';
import attachmentEntryState from '@/components/CreateApplication/attachmentEntryState';

vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@/api/blacklist', () => ({ checkVehicleBlacklist: async () => null }));
vi.mock('@/api/marks', () => ({ listMarks: async () => [] }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 'test' }) }));
const notify = vi.fn();
vi.mock('@/stores/deletions', () => ({ useDeletionsStore: () => ({ notify }) }));

const places = [{ id: 1, status: 'active' }, { id: 2, status: 'active' }, { id: 3, status: 'inactive' }];
const org = '/organizations/5/unload-places';
const company = '/companies/6/unload-places';
const replies = new Map();
function hold(url) {
  let release;
  replies.set(url, new Promise(done => { release = done; }));
  return release;
}
enableAutoUnmount(afterEach);
afterEach(() => { vi.restoreAllMocks(); });
beforeEach(() => {
  vi.clearAllMocks();
  replies.clear();
  replies.set('/unload-places', places);
  replies.set(org, [{ id: 1 }, { id: 3 }]);
  apiRequest.mockImplementation(async url => ({ ok: true, json: async () => replies.get(url) || [] }));
});

// Реальная форма авто, переключение и синхронизация родителя. У ТМЦ отдельного ввода нет.
async function openForm(organizationId = null, companyId = null) {
  const { onApplicationUnloadPlacesChange, syncUnloadPlacesToCars } = CreateApplication.methods;
  const w = mount({
    mixins: [attachmentEntryState],
    data() {
      const car = { local_id: 'a', attachment_type: 'cars' };
      return {
        attachments: [car, { local_id: 'b', attachment_type: 'items' }], selectedAttachment: car,
        vehiclesByAttachment: { a: [{ id: 1, plateNumber: 'По факту', mark: 'А', unloadPlaces: [2] }] },
        applicationUnloadPlaces: [], unloadPlacesCleared: false, organizationId,
      };
    },
    methods: {
      onApplicationUnloadPlacesChange, syncUnloadPlacesToCars, formatUnloadPlacesDisplay: () => '',
      attachmentKey: item => item?.local_id,
      rowsForAttachment(type, key) { return this.vehiclesByAttachment[key] || []; },
    },
    render() {
      return this.selectedAttachment.attachment_type === 'cars' ? h(VehicleForm, {
        ref: 'vehicleForm', applicationUnloadPlaces: this.applicationUnloadPlaces, unloadPlacesCleared: this.unloadPlacesCleared,
        userOrganizationId: this.organizationId, userCompanyId: companyId,
        'onUpdate:unload-places': this.onApplicationUnloadPlacesChange,
      }) : null;
    },
  }, { global: { stubs: { ExistingCarsModal: true, TargetTablesGrid: true, AppIcon: true } } });
  await flushPromises();
  return w.vm;
}
async function select(form, index) {
  form.selectedAttachment = form.attachments[index];
  await flushPromises();
}

it('сохраняет место строки дубликата после авто → ТМЦ → авто и поздней загрузки мест', async () => {
  const form = await openForm();
  await form.$refs.vehicleForm.editVehicle(form.vehiclesByAttachment.a[0]);
  await select(form, 1);
  const release = hold('/unload-places');
  form.organizationId = 5;
  await select(form, 0);
  expect(form.$refs.vehicleForm.selectedUnloadingPlaces).toEqual([2]);
  release(places);
  await flushPromises();
  expect(form.$refs.vehicleForm.selectedUnloadingPlaces).toEqual([2]);
  expect(form.vehiclesByAttachment.a[0].unloadPlaces).toEqual([2]);
  expect(notify).not.toHaveBeenCalled();
});

it('автоматически выбирает только активные места один раз и помнит явное снятие без правки строки', async () => {
  const form = await openForm(5);
  expect(form.applicationUnloadPlaces).toEqual([1]);
  form.$refs.vehicleForm.toggleUnloadingPlace(places[0]);
  await select(form, 1);
  await select(form, 0);
  expect(form.applicationUnloadPlaces).toEqual([]);
  expect(form.$refs.vehicleForm.selectedUnloadingPlaces).toEqual([]);
  expect(form.vehiclesByAttachment.a[0].unloadPlaces).toEqual([]);
  expect(notify).toHaveBeenCalledTimes(1);
});

it.each([true, false])('не перезаписывает выбор при позднем ответе организации, снятие %s', async clear => {
  const form = await openForm();
  const release = hold(org);
  form.organizationId = 5;
  await flushPromises();
  const editor = form.$refs.vehicleForm;
  editor.toggleUnloadingPlace(places[1]);
  if (clear) editor.toggleUnloadingPlace(places[1]);
  await flushPromises();
  release([{ id: 1 }]);
  await flushPromises();
  expect(form.applicationUnloadPlaces).toEqual(clear ? [] : [2]);
  expect(editor.selectedUnloadingPlaces).toEqual(clear ? [] : [2]);
  expect(notify).not.toHaveBeenCalled();
});

it('при пустом списке организации по-прежнему берёт места компании', async () => {
  replies.set(org, []);
  replies.set(company, [{ id: 2 }]);
  const form = await openForm(5, 6);
  expect(form.applicationUnloadPlaces).toEqual([2]);
  expect(notify).toHaveBeenCalledTimes(1);
});

it('после ухода из авто не запускает отложенные эффекты загрузки', async () => {
  const release = hold(company);
  const form = await openForm(null, 6);
  const editor = form.$refs.vehicleForm;
  await select(form, 1);
  const listen = vi.spyOn(document, 'addEventListener');
  release([{ id: 1 }]);
  await flushPromises();
  try {
    expect(editor.warningTimer).toBeNull();
    expect(listen).not.toHaveBeenCalledWith('click', editor.handleDocumentClick);
    expect(notify).not.toHaveBeenCalled();
  } finally {
    clearInterval(editor.warningTimer);
    document.removeEventListener('click', editor.handleDocumentClick);
  }
});
