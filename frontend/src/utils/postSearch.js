import { apiRequest } from '@/api/client';

// The table keeps its complete passage state for counters and live updates.
// Only the displayed rows are intersected with the scoped server response.
export function postSearch(path, tableId) {
  return {
    data: () => ({ postMatches: null, similarPostIds: new Set(), postSearchTimer: null, postSearchSeq: 0 }),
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
      clearTimeout(this.postSearchTimer);
      this.postSearchSeq++;
    },
    methods: {
      schedulePostSearch() {
        clearTimeout(this.postSearchTimer);
        const seq = ++this.postSearchSeq;
        this.postMatches = null;
        this.similarPostIds = new Set();
        const url = this.postSearchUrl;
        if (!url) return;
        this.postSearchTimer = setTimeout(async () => {
          try {
            const response = await apiRequest(url);
            const rows = response.ok ? await response.json() : [];
            if (seq !== this.postSearchSeq) return;
            this.postMatches = new Set(rows.map(row => row.id));
            this.similarPostIds = new Set(rows.filter(row => row.similar_plate).map(row => row.id));
          } catch {
            if (seq === this.postSearchSeq) this.postMatches = new Set();
          }
        }, 220);
      },
    },
  };
}
