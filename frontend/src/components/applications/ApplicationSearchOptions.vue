<template>
  <BaseModal
    :show="show"
    title="Дополнительные фильтры"
    width="650px"
    content-testid="application-search-options"
    @close="emit('close')"
  >
    <div class="search-options">
      <label class="wide">
        Поиск по словам
        <textarea
          v-model="draft.text"
          class="lk-textarea"
          rows="2"
          placeholder="Например, чистка вентиляции"
          :aria-invalid="Boolean(problem)"
          :aria-describedby="problem ? 'search-options-error' : undefined"
          data-testid="search-text"
        />
        <span
          v-if="problem"
          id="search-options-error"
          class="search-error"
          role="alert"
        >{{ problem }}</span>
      </label>
      <div
        v-for="field in textFields"
        :key="field.key"
        role="group"
        :aria-label="field.label"
      >
        <span>{{ field.label }}</span>
        <BaseDropdown
          v-model="draft[field.key]"
          :options="field.options"
          :placeholder="field.label"
          teleport
        />
      </div>
      <template v-if="canParty || canSender">
        <hr class="wide">
        <div
          v-if="canParty"
          :class="{ wide: !canSender }"
          role="group"
          aria-label="За кого подана"
        >
          <span>За кого подана</span>
          <BaseDropdown
            v-model="draft.party"
            :options="parties"
            placeholder="За кого подана"
            teleport
          />
        </div>
        <div
          v-if="canSender"
          :class="{ wide: !canParty }"
          role="group"
          aria-label="Кто подал"
        >
          <span>Кто подал</span>
          <BaseDropdown
            v-model="draft.sender"
            :options="senders"
            placeholder="Кто подал"
            teleport
          />
        </div>
        <FilterTabs
          v-if="hasPair"
          class="wide"
          :tabs="logic"
          :model-value="draft.either ? 'either' : 'both'"
          testid-prefix="search-logic-"
          @update:model-value="draft.either = $event === 'either'"
        />
        <div class="wide search-note">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            fill="none"
            aria-hidden="true"
          >
            <path d="M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 11v5m0-9v.5" />
          </svg>
          {{ note }}
        </div>
      </template>
    </div>
    <template #actions>
      <button
        type="button"
        class="lk-button lk-button--ghost"
        data-testid="search-cancel"
        @click="emit('close')"
      >
        Отмена
      </button>
      <button
        type="button"
        class="lk-button lk-button--primary"
        data-testid="search-apply"
        :disabled="Boolean(problem)"
        @click="apply"
      >
        Применить
      </button>
    </template>
  </BaseModal>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import BaseDropdown from '@/components/ui/BaseDropdown.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import FilterTabs from '@/components/ui/FilterTabs.vue';

const props = defineProps({
  show: Boolean,
  value: { type: Object, default: () => ({}) },
  canParty: Boolean,
  canSender: Boolean,
});
const emit = defineEmits(['close', 'apply']);

const textFields = [
  {
    key: 'exact', label: 'Совпадение',
    options: [{ id: false, name: 'Похожие слова и опечатки' }, { id: true, name: 'Точная фраза' }],
  },
  {
    key: 'all', label: 'Темы через запятую',
    options: [{ id: false, name: 'Любая тема' }, { id: true, name: 'Все темы' }],
  },
];
const parties = [{ id: false, name: 'Любая организация' }, { id: true, name: 'Арендатор' }];
const senders = [
  { id: '', name: 'Все отправители' },
  { id: 'renter', name: 'Арендатор' },
  { id: 'bureau', name: 'Бюро' },
];
const logic = [{ key: 'both', label: 'Оба условия' }, { key: 'either', label: 'Любое условие' }];

function allowed(value) {
  const party = props.canParty && value?.party === true;
  const sender = props.canSender && senders.some(item => item.id === value?.sender) ? value.sender : '';
  return {
    text: typeof value?.text === 'string' ? value.text : '',
    exact: value?.exact === true,
    all: value?.all === true,
    party,
    sender,
    either: party && sender !== '' && value.either === true,
  };
}

const draft = ref(allowed(props.value));
const hasPair = computed(() => draft.value.party && draft.value.sender !== '');
watch(() => props.show, open => {
  if (open) draft.value = allowed(props.value);
});
watch([() => props.canParty, () => props.canSender], () => {
  draft.value = allowed(draft.value);
});
watch(hasPair, active => {
  if (!active) draft.value.either = false;
});

const note = computed(() => {
  if (draft.value.party && !draft.value.sender) {
    return 'Включены заявки, которые Бюро оформило за арендаторов. Тип организации берётся из текущего справочника.';
  }
  if (!props.canSender) return 'Тип организации берётся из текущего справочника.';
  if (!props.canParty) return 'Тип отправителя берётся из текущего справочника.';
  return 'Тип организации и тип отправителя можно выбрать независимо. Данные берутся из текущих справочников.';
});

const topics = computed(() => draft.value.text
  .split(draft.value.exact ? ',' : /[,;]/)
  .map(topic => topic.trim().replace(/\s+/g, ' '))
  .filter(Boolean));
const query = computed(() => {
  const spaced = topics.value.join(', ');
  return [...spaced].length <= 240 ? spaced : topics.value.join(',');
});
const problem = computed(() => {
  if ([...draft.value.text].length > 240) return 'Введите не более 240 символов.';
  if (topics.value.length > 8) return 'Укажите не более 8 тем.';
  if (topics.value.reduce((sum, topic) => sum + topic.split(' ').length, 0) > 24) return 'Введите не более 24 слов.';
  return '';
});

function apply() {
  if (!problem.value) emit('apply', { ...allowed(draft.value), text: query.value });
}
</script>

<style scoped>
.search-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
  padding: 22px 26px;
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.45;
}

.search-options > * { min-width: 0; }
.wide { grid-column: 1 / -1; }

.lk-textarea {
  display: block;
  margin-top: 8px;
  min-height: 62px;
  line-height: 1.5;
  font-weight: 400;
}

.search-error {
  display: block;
  margin-top: 6px;
  color: var(--danger-text);
}

.search-options :deep(.base-dropdown),
.search-options :deep(.base-dropdown__button) {
  width: 100%;
  max-width: none;
  min-width: 0;
}

.search-options [role="group"] :deep(.base-dropdown) { margin-top: 6px; }

hr {
  width: 100%;
  margin: 0;
  border: 0;
  border-top: 1px solid var(--border);
}

.search-note {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-weight: 400;
  line-height: 1.55;
}

.search-note svg {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--accent-text);
}

.lk-button {
  min-height: 38px;
  padding: 10px 17px;
  font-size: 14px;
  line-height: 1.35;
  font-weight: 550;
}

@media (max-width: 767.98px) {
  .search-options {
    grid-template-columns: minmax(0, 1fr);
    gap: 13px;
    padding: 14px;
  }
  .lk-textarea { font-size: 16px; }
  .lk-button { padding: 9px 12px; font-size: 12px; }
}
</style>
