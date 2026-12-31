import { defineAsyncComponent, markRaw } from 'vue';
import actorFilters, { actorLabels, selected } from './actorFilters';
import { listCenterAttachmentTypes, previewSelection, exportSelection, downloadSelectionBlanks } from '@/api/applicationSelection';
import { useDeletionsStore } from '@/stores/deletions';

const emptyOptions = () => ({ text: '', exact: false, all: false, party: [], sender: [], either: false });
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
  mixins: [actorFilters],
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
      selectionDialog: emptyDialog(),
      selectionRequest: null,
    };
  },
  computed: {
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
    exportTitle() {
      if (this.typeChoicePending) return this.typeAction ? 'Выгрузка недоступна. Уточните выбор вложений' : 'Проверяем выбранные типы вложений';
      if (this.senderChoicePending) return this.senderState === 'loading' ? 'Проверяем типы отправителей' : 'Выгрузка недоступна. Уточните выбор отправителей';
      if (this.exporting) return 'Готовим файл';
      return this.selectionActive ? 'Выбрать вложения для выгрузки' : 'Выгрузить реестр заявок в Excel';
    },
    selectionActions() {
      const actions = [];
      if (this.typeAction) actions.push({ key: 'type', label: this.typeAction, run: this.resolveTypeChoice });
      if (this.senderChoicePending && this.senderState === 'error') {
        actions.push({ key: 'retry', label: 'Повторить загрузку типов отправителей', run: this.loadSenderTypes });
      } else if (this.senderChoicePending && this.senderState === 'ready') {
        actions.push({ key: 'sender', label: 'Тип отправителя недоступен. Уточнить выбор', run: this.openSearchOptions });
      }
      return actions;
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
    this.closeSelection();
  },
  watch: {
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
