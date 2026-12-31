import { defineAsyncComponent, markRaw } from 'vue';
import { apiRequest } from '@/api/client';
import { listCenterAttachmentTypes, previewSelection, exportSelection, downloadSelectionBlanks } from '@/api/applicationSelection';
import { useDeletionsStore } from '@/stores/deletions';

const emptyOptions = () => ({ text: '', exact: false, all: false, party: [], sender: [], either: false });
const legacySenders = { renter: 'Арендатор', bureau: 'Бюро' };
const selected = value => Array.isArray(value) ? value.length > 0 : Boolean(value);

function senderOptions(types) {
  const counts = new Map();
  for (const { name } of types) {
    const key = name.trim().toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return types.map(({ id, name, code }) => {
    const title = name.trim();
    const duplicate = counts.get(title.toLowerCase()) > 1;
    return { id, code, name: !title ? 'Тип №' + id : duplicate ? title + ' · №' + id : title };
  });
}

function actorLabels({ party, sender, either }, types) {
  const parties = Array.isArray(party) ? party : party === true ? ['Арендатор'] : [];
  const senders = Array.isArray(sender)
    ? sender.map(id => types.find(type => type.id === id)?.name)
    : [legacySenders[sender]];
  const groups = [
    parties.length && 'За кого подана — ' + parties.join(', '),
    selected(sender) && 'Кто подал — ' + senders.filter(Boolean).join(', '),
  ];
  return groups.filter(Boolean).join(either ? ' или ' : ' и ');
}
const emptyDialog = () => ({
  show: false, busy: false, loading: false, rows: [], revision: '', error: '', title: '', subtitle: '', params: {},
});

export function selectionConditions(types, tags, options) {
  const params = {};
  if (types.length) params.attachment_type_ids = types.join(',');
  if (tags.length) params.tags = tags.join(',');
  if (options.text) {
    params.work_query = options.text;
    params.work_mode = options.all ? 'all' : 'any';
    if (options.exact) params.work_exact = 'true';
  }
  const { party, sender, either } = options;
  if (party === true) params.tenant_party = 'renter';
  else if (party?.length) params.party_types = party.join(',');
  if (sender === 'renter' || sender === 'bureau') params.sender_kind = sender;
  else if (Array.isArray(sender) && sender.length) params.sender_type_ids = sender.join(',');
  if (selected(party) && selected(sender)) params.tenant_logic = either ? 'either' : 'both';
  return params;
}

function typeLabel(item) {
  return item.display_name?.trim() || item.name?.trim() || item.title?.trim() || 'Тип №' + item.id;
}

function typeOptions(types) {
  const active = [];
  const archived = [];
  for (const item of types) {
    const label = typeLabel(item);
    if (item.is_active) active.push({ value: item.id, label });
    else archived.push({ value: item.id, label: label + ' · архивный', original: label });
  }
  return active.concat(archived);
}

function availableTypes(selected, options) {
  const available = new Set(options.map(option => option.value));
  return selected.filter(id => available.has(id));
}

export default {
  components: {
    ApplicationSearchOptions: defineAsyncComponent(() => import('@/components/applications/ApplicationSearchOptions.vue')),
    ApplicationSelectionModal: defineAsyncComponent(() => import('@/components/applications/ApplicationSelectionModal.vue')),
  },
  data() {
    return {
      selectedAttachmentTypes: [],
      centerTypes: [],
      typeRequest: null,
      typeLoadFailed: false,
      searchOptions: emptyOptions(),
      searchOptionsOpen: false,
      senderTypes: [],
      senderState: 'idle',
      senderRequest: null,
      selectionDialog: emptyDialog(),
      selectionRequest: null,
    };
  },
  computed: {
    canFilterParty() {
      return this.can('page.admin.directories');
    },
    canFilterSender() {
      return this.can('page.admin.users');
    },
    needsSenderTypes() {
      const { sender } = this.searchOptions;
      return this.canFilterSender && (this.searchOptionsOpen || (Array.isArray(sender) && sender.length > 0));
    },
    senderChoicePending() {
      const { sender } = this.searchOptions;
      return Array.isArray(sender) && sender.length > 0 &&
        (this.senderState !== 'ready' || sender.some(id => !this.senderTypes.some(type => type.id === id)));
    },
    centerDemoActive() {
      return this.onboardingStore?.isActive && ['accept', 'approve'].includes(this.onboardingStore.activeTourKey);
    },
    centerTypeOwner() {
      // Маркер меняется сразу при переходе в другую учётную запись, до ответа /users/me.
      if (this.authStore && !this.authStore.token) return null;
      return this.authStore?.userId ?? this.currentUserId;
    },
    typeChoicePending() {
      return Boolean(this.typeRequest?.requested.length && this.typeRequest.kept === this.selectedAttachmentTypes);
    },
    typeAction() {
      if (this.typeLoadFailed) {
        return this.typeChoicePending ? 'Выбор не проверен. Повторить' : 'Повторить загрузку типов вложений';
      }
      return this.typeChoicePending && !this.typeRequest.controller ? 'Тип недоступен. Сбросить выбор' : '';
    },
    attachmentTypeFilter() {
      const selected = this.centerTypes.filter(o => this.selectedAttachmentTypes.includes(o.value));
      const names = selected.map(o => o.original || o.label);
      const pair = names.length === 2 && names.includes('Ввоз') && names.includes('Вывоз');
      const selectionText = pair ? 'Ввоз и вывоз' : selected.length === 1 ? selected[0].original || '' : '';
      return {
        field: 'selectedAttachmentTypes', values: this.selectedAttachmentTypes,
        options: this.centerTypes, testid: 'center-filter-attachment-types',
        allLabel: this.typeLoadFailed ? 'Нет списка типов' : 'Тип вложения',
        summaryLabel: 'Вложения', selectionText,
      };
    },
    searchOptionsActive() {
      return this.searchOptionCount > 0;
    },
    searchOptionCount() {
      const { text, sender, party } = this.searchOptions;
      return [text, sender, party].filter(selected).length;
    },
    selectionActive() {
      return Boolean(this.selectedAttachmentTypes.length || this.searchOptionsActive);
    },
    selectionFilterLabel() {
      const count = this.searchOptionCount;
      return count ? 'Ещё · ' + count : 'Ещё';
    },
    selectionHeading() {
      const { options, selectionText } = this.attachmentTypeFilter;
      const titles = options.filter(o => this.selectedAttachmentTypes.includes(o.value)).map(o => o.label);
      return selectionText || titles.join(', ') || (this.searchOptions.text ? 'Работы' : 'Все типы вложений');
    },
    selectionSummary() {
      const { text } = this.searchOptions;
      const actors = actorLabels(this.searchOptions, this.senderTypes);
      const { date_from: from, date_to: to } = this.buildApplicationsFilterParams();
      const date = value => value?.split('-').reverse().join('.');
      const range = from === to ? date(from) : [date(from), date(to)].filter(Boolean).join(' — ');
      const organizations = this.organizations.filter(o => this.selectedOrganizationIds.includes(o.id)).map(o => o.name);
      return [...organizations, actors, range, text].filter(Boolean).join(' · ');
    },
  },
  mounted() {
    this.loadCenterTypes();
  },
  beforeUnmount() {
    this.typeRequest?.controller?.abort();
    this.senderRequest?.abort();
    this.closeSelection();
  },
  watch: {
    needsSenderTypes(needed) {
      if (!needed) this.clearSenderTypes();
      else if (this.senderState === 'idle') this.loadSenderTypes();
    },
    canFilterSender(allowed) {
      if (!allowed) this.removeActorFilter('sender');
    },
    canFilterParty(allowed) {
      if (!allowed) this.removeActorFilter('party');
    },
    centerDemoActive(active) {
      this.resetCenterSelection();
      if (!this.authStore.token) return;
      this.loadCenterTypes();
      // При выходе useRevealFirstApplication уже перечитывает обычный список.
      if (active) this.applyFilters();
    },
    centerTypeOwner(userId, previous) {
      if (!previous && !this.authStore?.userId) return;
      this.resetCenterSelection();
      this.showDownloadModal = false;
      this.selectedApplication = null;
      if (!userId) return;
      if (this.archiveMode === 'archive' && !this.canViewArchive) {
        this.archiveMode = 'active';
        return;
      }
      this.loadCenterTypes();
      this.applyFilters();
    },
  },
  methods: {
    removeActorFilter(key) {
      if (!selected(this.searchOptions[key])) return;
      this.searchOptions = { ...this.searchOptions, [key]: [], either: false };
      this.closeSelection();
      this.applyFilters();
    },
    clearSenderTypes() {
      this.senderRequest?.abort();
      this.senderRequest = null;
      this.senderTypes = [];
      this.senderState = 'idle';
    },
    async loadSenderTypes() {
      if (!this.needsSenderTypes || this.senderRequest) return;
      const controller = markRaw(new AbortController());
      this.senderRequest = controller;
      this.senderState = 'loading';
      try {
        const response = await apiRequest('/user-types', {
          signal: controller.signal, keepDefaultTimeout: true, localServerErrors: true,
        });
        const types = response.ok && await response.json();
        if (controller.signal.aborted || !this.needsSenderTypes) return;
        if (!Array.isArray(types) || !types.length || new Set(types.map(t => t.id)).size !== types.length ||
            types.some(t => !Number.isSafeInteger(t.id) || t.id < 1 || typeof t.name !== 'string' ||
              typeof t.code !== 'string')) {
          throw new Error('Не удалось получить типы отправителей');
        }
        this.senderTypes = senderOptions(types);
        this.senderState = 'ready';
      } catch {
        // Справочник не определяет сам фильтр: при ошибке сохраняем выбранные ID.
        if (!controller.signal.aborted) this.senderState = 'error';
      } finally {
        if (this.senderRequest === controller) this.senderRequest = null;
      }
    },
    resetCenterSelection() {
      this.typeRequest?.controller?.abort();
      this.typeRequest = null;
      this.clearCenterScope();
      this.typeLoadFailed = false;
      this.clearSelectionFilters();
      this.centerTypes = [];
    },
    resolveTypeChoice() {
      if (this.typeLoadFailed) return this.loadCenterTypes();
      this.typeRequest = null;
    },
    clearCenterScope() {
      // Прежние строки и снимок опроса не принадлежат новой вкладке или пользователю (#1158).
      this.closeSelection();
      this.fetchSeq++;
      this.clearApplicationsList();
      this._pollKnownIds = null;
      this.pollPrimed = false;
      this.loading = true;
      this.isInitialLoad = true;
    },
    async loadCenterTypes({ onSwitch } = {}) {
      const previous = this.typeRequest;
      previous?.controller?.abort();
      // При быстром возврате на вкладку сохраняем исходный выбор до ответа.
      // Сброс или ручное изменение фильтра во время ожидания имеет приоритет.
      const requested = previous?.kept === this.selectedAttachmentTypes ? previous.requested : this.selectedAttachmentTypes;
      if (onSwitch) {
        this.centerTypes = this.centerTypes.filter(option => !option.original);
        this.selectedAttachmentTypes = availableTypes(requested, this.centerTypes);
      }
      const kept = this.selectedAttachmentTypes;
      const controller = new AbortController();
      this.typeRequest = markRaw({ controller, requested, kept });
      this.typeLoadFailed = false;
      if (!requested.length) onSwitch?.();
      try {
        const types = await listCenterAttachmentTypes(this.archiveMode === 'archive', controller.signal);
        if (controller.signal.aborted) return;
        this.centerTypes = typeOptions(types);
      } catch {
        if (controller.signal.aborted) return;
        this.typeLoadFailed = true;
      }
      const unchanged = kept === this.selectedAttachmentTypes;
      const selected = unchanged ? requested : this.selectedAttachmentTypes;
      const valid = availableTypes(selected, this.centerTypes);
      const changed = valid.length !== this.selectedAttachmentTypes.length ||
        valid.some((id, index) => id !== this.selectedAttachmentTypes[index]);
      if (changed) this.selectedAttachmentTypes = valid;
      // Потеря последнего типа не должна переключить выгрузку на полный реестр без подтверждения.
      this.typeRequest = selected.length > valid.length && (this.typeLoadFailed || !valid.length)
        ? markRaw({ requested: selected, kept: this.selectedAttachmentTypes }) : null;
      if (onSwitch && requested.length && unchanged) onSwitch();
      else if (changed) this.applyFilters();
    },
    selectionParams() {
      return selectionConditions(this.selectedAttachmentTypes, this.selectedTags, this.searchOptions);
    },
    openSearchOptions() {
      this.showFilterModal = false;
      this.searchOptionsOpen = true;
      this.loadSenderTypes();
    },
    applySearchOptions(next) {
      const party = this.canFilterParty ? next.party : [];
      const sender = this.canFilterSender ? next.sender : [];
      this.searchOptions = {
        ...next,
        party: Array.isArray(party) ? [...party] : party,
        sender: Array.isArray(sender) ? [...sender] : sender,
        either: selected(party) && selected(sender) && next.either,
      };
      this.searchOptionsOpen = false;
      this.applyFilters();
    },
    clearSelectionFilters() {
      this.clearSenderTypes();
      this.selectedAttachmentTypes = [];
      this.searchOptions = emptyOptions();
      this.searchOptionsOpen = false;
      if (this.typeLoadFailed) this.loadCenterTypes();
    },
    closeSelection() {
      this.selectionRequest?.abort();
      this.selectionRequest = null;
      this.selectionDialog = emptyDialog();
    },
    openSelection() {
      if (this.typeChoicePending || this.senderChoicePending || !this.can('action.export.applications')) return;
      this.closeSelection();
      this.selectionDialog = {
        ...emptyDialog(), show: true, title: this.selectionHeading, subtitle: this.selectionSummary,
        params: this.buildApplicationsFilterParams(),
      };
      return this.reloadSelection();
    },
    async reloadSelection() {
      const state = this.selectionDialog;
      if (!state.show || state.busy) return;
      this.selectionRequest?.abort();
      const req = markRaw(new AbortController());
      this.selectionRequest = req;
      state.loading = true;
      state.error = '';
      state.rows = [];
      state.revision = '';
      try {
        const data = await previewSelection(state.params, req.signal);
        if (!req.signal.aborted) Object.assign(state, data);
      } catch (error) {
        if (!req.signal.aborted) state.error = error.message || 'Не удалось получить вложения';
      } finally {
        if (!req.signal.aborted) state.loading = false;
      }
    },
    selectionExcel({ rows, withStats }) {
      return this.saveSelection(rows, withStats);
    },
    selectionSingle(row) {
      return this.saveSelection([row]);
    },
    selectionBlanks(rows) {
      return this.saveSelection(rows);
    },
    async saveSelection(rows, withStats) {
      const state = this.selectionDialog;
      if (!state.show || state.busy || state.loading || !state.revision || !rows.length) return;
      const req = markRaw(new AbortController());
      this.selectionRequest = req;
      state.busy = true;
      try {
        if (typeof withStats === 'boolean') {
          await exportSelection(state.params, state.revision, rows, withStats, req.signal);
        } else {
          await downloadSelectionBlanks(state.params, state.revision, rows, req.signal);
        }
      } catch (error) {
        if (req.signal.aborted) return;
        const message = error.message || 'Не удалось скачать выбранные вложения';
        if (error.status === 409) state.error = message;
        else useDeletionsStore().notify({ prefix: message, type: 'error' });
      } finally {
        if (!req.signal.aborted) state.busy = false;
      }
    },
  },
};
