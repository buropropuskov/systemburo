import { buildSearchVariants, matchesSearch } from '@/utils/searchVariants';
import { apiRequest } from '@/api/client';

// The table keeps its complete passage state for counters and live updates.
// Only the displayed rows are intersected with the scoped server response.
export function postSearch(path, tableId) {
  return {
    data: () => ({ postMatches: null, similarPostIds: new Set(), postSearchTimer: null, postSearchSeq: 0, postSearchController: null }),
    computed: {
      postSearchUrl() {
        const query = this.searchQuery?.trim();
        const id = this[tableId];
        return query && id ? path + id + '?q=' + encodeURIComponent(query) : '';
      },
    },
    watch: {
      postSearchUrl: { immediate: true, handler: 'schedulePostSearch' },
      refreshSeq: 'schedulePostSearch',
    },
    beforeUnmount() {
      this.cancelPostSearch();
    },
    methods: {
      cancelPostSearch() {
        this.postSearchSeq++;
        clearTimeout(this.postSearchTimer);
        this.postSearchController?.abort();
        this.postSearchController = null;
      },
      filterPostRows(rows, fields) {
        if (this.postMatches) return rows.filter(row => this.postMatches.has(row.id));
        const variants = buildSearchVariants(this.searchQuery);
        if (!variants.length) return rows;
        return rows.filter(row => matchesSearch(fields(this, row).filter(Boolean).join(' '), variants));
      },
      schedulePostSearch() {
        this.cancelPostSearch();
        const seq = this.postSearchSeq;
        this.postMatches = null;
        this.similarPostIds = new Set();
        const url = this.postSearchUrl;
        if (!url) return;
        this.postSearchTimer = setTimeout(async () => {
          const controller = new AbortController();
          this.postSearchController = controller;
          try {
            const response = await apiRequest(url, { signal: controller.signal, keepDefaultTimeout: true });
            const rows = response.ok ? await response.json() : [];
            if (seq !== this.postSearchSeq) return;
            this.postMatches = new Set(rows.map(row => row.id));
            this.similarPostIds = new Set(rows.filter(row => row.similar_plate).map(row => row.id));
          } catch {
            if (seq === this.postSearchSeq) this.postMatches = new Set();
          } finally {
            if (seq === this.postSearchSeq) this.postSearchController = null;
          }
        }, 220);
      },
    },
  };
}

export function carsSearchFields(table, item) {
  return [
    item.car_number,
    item.car_brand,
    item.organization_name,
    item.company,
    table.formatUnloadPlaces(item),
    table.formatDate(item.entry_date_to),
    item.status
  ];
}

export function peopleSearchFields(table, item) {
  return [
    item.last_name,
    item.first_name,
    item.middle_name || '',
    item.organization_name,
    table.formatDate(item.entry_date_to),
    item.pass_time || '',
    item.status
  ];
}

export function factSearchFields(table, item) {
  return [
    item.organization_name,
    table.tableType === 'cars' ? item.car_brand : '',
    table.tableType === 'cars' ? (item.company || '') : '',
    item.status,
    table.tableType === 'cars'
      ? table.formatTimeRange(item.entry_time_from, item.entry_time_to)
      : table.formatPassTime(item.pass_time),
    table.formatDate(item.entry_date_to),
  ];
}
