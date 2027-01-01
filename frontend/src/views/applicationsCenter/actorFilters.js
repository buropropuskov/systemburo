import { markRaw } from 'vue';
import { apiRequest } from '@/api/client';

const legacySenders = { renter: 'Арендатор', bureau: 'Бюро' };
export const selected = value => Array.isArray(value) ? value.length > 0 : Boolean(value);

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

export function actorLabels({ party, sender, either }, types) {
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

export default {
  data() {
    return {
      senderTypes: [],
      senderState: 'idle',
      senderRequest: null,
    };
  },
  beforeUnmount() {
    this.senderRequest?.abort();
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
    searchDialogProps() {
      return {
        show: this.searchOptionsOpen,
        value: this.searchOptions,
        canParty: this.canFilterParty,
        canSender: this.canFilterSender,
        senderTypes: this.senderTypes,
        senderState: this.senderState,
      };
    },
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
  },
};
