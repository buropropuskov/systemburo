<template>
  <aside
    class="template-review"
    aria-label="Проверка бланка"
  >
    <h3>Проверка бланка</h3>
    <div
      class="review-samples"
      role="group"
      aria-label="Размер списка"
    >
      <button
        v-for="option in samples"
        :key="option.label"
        type="button"
        class="lk-button"
        :aria-label="`${option.label} список`"
        :aria-pressed="long === option.long"
        :disabled="loading"
        @click="$emit('sample', option.long)"
      >
        <span>{{ option.label }}<span class="sample-noun"> список</span></span>
      </button>
    </div>

    <p
      v-if="loading"
      role="status"
    >
      Готовим пример…
    </p>
    <template v-else-if="error">
      <div role="alert">
        <strong class="review-error">Не удалось подготовить пример</strong>
        <p>{{ error }}</p>
      </div>
      <div class="review-unit">
        <strong>Что проверить</strong>
        <p>Проверьте границы списка и привязки полей. Затем выберите пример ещё раз.</p>
        <button
          type="button"
          class="lk-button review-edit"
          @click="$emit('edit')"
        >
          К настройкам
        </button>
      </div>
    </template>
    <template v-else-if="result">
      <div role="status">
        <div
          v-for="section in sections"
          :key="section.title"
          class="review-unit"
        >
          <strong>{{ section.title }}</strong>
          <p>{{ section.description }}</p>
        </div>
      </div>
      <div
        v-if="long"
        class="review-unit"
      >
        <strong>Перед печатью</strong>
        <p>Скачайте пример и проверьте в Excel, как список и подписи размещаются на листах A4.</p>
      </div>
      <component
        :is="unbound.length > 2 ? 'details' : 'div'"
        v-if="unbound.length"
        class="review-unit"
      >
        <summary v-if="unbound.length > 2">
          Без привязки · {{ unbound.length }}
        </summary>
        <p
          v-for="field in unbound"
          :key="field.path"
        >
          Поле «{{ field.label }}» не привязано
        </p>
      </component>
      <button
        type="button"
        class="lk-button lk-button--ghost"
        @click="$emit('download')"
      >
        <AppIcon
          name="download"
          :size="16"
        />
        Скачать пример
      </button>
    </template>
    <p v-else>
      Выберите размер списка, чтобы подготовить пример.
    </p>
  </aside>
</template>

<script setup>
import { computed } from 'vue';
import AppIcon from '@/components/icons/AppIcon.vue';
import { pluralRu } from '@/utils/entityCount';

const props = defineProps({
  result: { type: Object, default: null },
  loading: Boolean,
  error: { type: String, default: '' },
  long: Boolean,
  mappings: { type: Array, default: () => [] },
  fieldGroups: { type: Array, default: () => [] },
  attachmentType: { type: String, default: '' },
  form: { type: Object, required: true },
});
defineEmits(['sample', 'download', 'edit']);

const samples = [
  { long: false, label: 'Короткий' },
  { long: true, label: 'Длинный' },
];
const lists = {
  people: { group: 'employee', title: 'Список сотрудников' },
  cars: { group: 'car', title: 'Список автомобилей' },
  items: { group: 'item', title: 'Список ТМЦ' },
};
const primary = computed(() => lists[props.attachmentType]);
const mapped = computed(() => props.mappings.filter(m => m.field_path && m.cell_ref?.trim()));
const hasList = group => mapped.value.some(m => m.field_path.startsWith(group + '.'));
const hasEquipment = computed(() =>
  props.attachmentType !== 'items' && props.form.itemsMaxListRows > 0 && hasList('item')
);

const unbound = computed(() => {
  const used = new Set(mapped.value.map(m => m.field_path));
  const fields = [];
  for (const group of props.fieldGroups) {
    const available = group.group === primary.value?.group || (group.group === 'item' && hasEquipment.value);
    for (const field of group.fields) {
      if ((field.is_list && !available) || used.has(field.path)) continue;
      fields.push(field);
      used.add(field.path);
    }
  }
  return fields;
});

// Это размеры примера. Номера строк и страницы зависят ещё и от повторных заголовков.
function describeCount(count, capacity) {
  const amount = `${count} ${pluralRu(count, ['запись', 'записи', 'записей'])}`;
  return capacity > 0 && count > capacity
    ? `${amount} · на ${count - capacity} больше, чем в шаблоне`
    : amount;
}

const sections = computed(() => {
  const { count, items_count: itemsCount } = props.result;
  const rows = [];
  if (primary.value && hasList(primary.value.group) && Number.isInteger(count) && count >= 0) {
    rows.push({ title: primary.value.title, description: describeCount(count, props.form.maxListRows) });
  }
  if (hasEquipment.value && Number.isInteger(itemsCount) && itemsCount >= 0) {
    rows.push({ title: 'Оборудование', description: describeCount(itemsCount, props.form.itemsMaxListRows) });
  }
  return rows;
});
</script>

<style scoped>
.template-review {
  container-type: inline-size;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 24px;
  color: var(--text);
  font-size: 14px;
  overflow-wrap: anywhere;
}

.template-review h3 {
  font-size: 19px;
  letter-spacing: -0.3px;
  margin: 0;
}

.template-review p {
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.55;
  margin: 5px 0 0;
}

.review-samples {
  display: flex;
  gap: 5px;
  padding: 4px;
  margin: 16px 0 21px;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
}

.review-samples .lk-button {
  flex: 1 1 0;
  min-width: 0;
  padding: 8px 2px;
  font-size: 13px;
  color: var(--text-muted);
  background: transparent;
  white-space: nowrap;
}

.review-samples .lk-button[aria-pressed="true"] {
  background: var(--accent-tint-solid);
  color: var(--accent-text);
  font-weight: 650;
}

.review-unit {
  border-top: 1px solid var(--border);
  padding: 19px 0;
}

.review-unit summary {
  color: var(--text-muted);
  font-size: 13px;
  cursor: pointer;
}

.review-error {
  color: var(--danger-text);
}

.template-review [role="alert"] {
  margin-bottom: 20px;
}

.review-edit {
  color: var(--accent-text);
  padding-inline: 0;
}

@container (max-width: 290px) {
  .sample-noun {
    display: none;
  }
}

@media (max-width: 767.98px) {
  .template-review {
    padding: 16px;
  }
}
</style>
