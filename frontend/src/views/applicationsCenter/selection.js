import { defineAsyncComponent, markRaw } from 'vue';
import { listAttachments } from '@/api/attachments';
import { previewSelection, exportSelection, downloadSelectionBlanks } from '@/api/applicationSelection';
import { useDeletionsStore } from '@/stores/deletions';

const emptyOptions = () => ({ text: '', exact: false, all: false, party: false, sender: '', either: false });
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
  if (options.party) params.tenant_party = 'renter';
  if (options.sender) params.sender_kind = options.sender;
  if (options.party && options.sender) params.tenant_logic = options.either ? 'either' : 'both';
  return params;
}

function typeLabel(item) {
  return item.display_name?.trim() || item.name?.trim() || item.title?.trim() || 'Тип №' + item.id;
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
      typeLoadFailed: false,
      searchOptions: emptyOptions(),
      searchOptionsOpen: false,
      selectionDialog: emptyDialog(),
      selectionRequest: null,
    };
  },
  computed: {
    attachmentTypeFilter() {
      const active = this.centerTypes.filter(o => this.selectedAttachmentTypes.includes(o.value));
      const names = active.map(o => o.label);
      const selectionText = names.length === 2 && names.includes('Ввоз') && names.includes('Вывоз') ? 'Ввоз и вывоз' : '';
      return {
        field: 'selectedAttachmentTypes', values: this.selectedAttachmentTypes,
        options: this.centerTypes, testid: 'center-filter-attachment-types',
        allLabel: this.typeLoadFailed ? 'Нет списка типов' : 'Тип вложения',
        summaryLabel: 'Вложения', selectionText,
      };
    },
    searchOptionsActive() {
      const { text, sender, party } = this.searchOptions;
      return Boolean(text || sender || party);
    },
    selectionActive() {
      return Boolean(this.selectedAttachmentTypes.length || this.searchOptionsActive);
    },
    selectionFilterLabel() {
      const { text, sender, party } = this.searchOptions;
      const count = [text, sender, party].filter(Boolean).length;
      return count ? 'Ещё · ' + count : 'Ещё';
    },
    selectionHeading() {
      const { options, selectionText } = this.attachmentTypeFilter;
      const titles = options.filter(o => this.selectedAttachmentTypes.includes(o.value)).map(o => o.label);
      return selectionText || titles.join(', ') || (this.searchOptions.text ? 'Работы' : 'Все типы вложений');
    },
    selectionSummary() {
      const { text, sender, party, either } = this.searchOptions;
      const actors = [party && 'За арендаторов', sender === 'renter' && 'Подал арендатор', sender === 'bureau' && 'Подало Бюро'];
      const { date_from: from, date_to: to } = this.buildApplicationsFilterParams();
      const date = value => value?.split('-').reverse().join('.');
      const range = from === to ? date(from) : [date(from), date(to)].filter(Boolean).join(' — ');
      const organizations = this.organizations.filter(o => this.selectedOrganizationIds.includes(o.id)).map(o => o.name);
      return [...organizations, actors.filter(Boolean).join(either ? ' или ' : ' и '), range, text].filter(Boolean).join(' · ');
    },
  },
  mounted() {
    this.loadCenterTypes();
  },
  beforeUnmount() {
    this.closeSelection();
  },
  watch: {
    currentUserId(_, previous) {
      if (!previous) return;
      this.closeSelection();
      this.clearSelectionFilters();
    },
  },
  methods: {
    async loadCenterTypes() {
      try {
        const types = await listAttachments();
        if (!Array.isArray(types)) throw new Error();
        this.centerTypes = types.map(item => ({ value: item.id, label: typeLabel(item) }));
        this.typeLoadFailed = false;
      } catch {
        this.typeLoadFailed = true;
      }
    },
    selectionParams() {
      return selectionConditions(this.selectedAttachmentTypes, this.selectedTags, this.searchOptions);
    },
    openSearchOptions() {
      this.showFilterModal = false;
      this.searchOptionsOpen = true;
    },
    applySearchOptions(next) {
      this.searchOptions = { ...next };
      this.searchOptionsOpen = false;
      this.applyFilters();
    },
    clearSelectionFilters() {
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
      if (!this.can('action.export.applications')) return;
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
