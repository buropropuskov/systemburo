<template>
  <BaseModal
    :show="show"
    title="Выгрузка вложений"
    width="880px"
    content-class="application-selection-modal"
    content-testid="application-selection"
    @close="emit('close')"
  >
    <LoaderSpinner
      v-if="loading"
      class="selection-state"
      label="Загрузка вложений…"
    />
    <div
      v-else-if="problem"
      class="selection-state"
      role="alert"
    >
      <p>{{ problem }}</p>
      <button
        type="button"
        class="lk-button lk-button--ghost"
        data-testid="selection-retry"
        :disabled="busy"
        @click="emit('retry')"
      >
        Повторить
      </button>
    </div>
    <p
      v-else-if="!rows.length"
      class="selection-state"
      role="status"
    >
      Нет подходящих вложений
    </p>
    <div
      v-else
      class="selection-body"
      :aria-busy="busy"
    >
      <div class="selection-heading">
        <div>
          <strong>{{ title }}</strong>
          <span v-if="subtitle">{{ subtitle }}</span>
        </div>
        <FilterTabs
          v-model="page"
          :tabs="tabs"
          testid-prefix="selection-"
        />
      </div>
      <template v-if="page === 'list'">
        <div class="selection-tools">
          <div role="status">
            <b>{{ chosen.length }} {{ pluralRu(chosen.length, ['вложение', 'вложения', 'вложений']) }}</b>
            <span> · {{ totalApps }} {{ pluralRu(totalApps, ['заявка', 'заявки', 'заявок']) }}</span>
          </div>
          <div class="selection-quick">
            <button
              type="button"
              data-testid="selection-all"
              :disabled="busy || allSelected"
              @click="selectFound"
            >
              {{ review.length ? 'Выбрать найденные' : 'Выбрать все' }}
            </button>
            <span aria-hidden="true" />
            <button
              type="button"
              data-testid="selection-clear"
              :disabled="busy || !chosen.length"
              @click="checked.clear()"
            >
              Снять выбор
            </button>
          </div>
        </div>
        <div class="selection-list">
          <template
            v-for="(item, index) in items"
            :key="item.key"
          >
            <div
              v-if="index === found.length"
              class="selection-review"
            >
              <b>{{ reviewTitle }}</b>
              <span>{{ manualCount ? 'Добавлено вручную — ' + manualCount : 'Можно включить вручную' }}</span>
            </div>
            <div
              class="selection-row"
              :class="{ selected: checked.has(item.key) }"
              :data-attachment="item.row.attachment_id"
              @click="select(item.key, !checked.has(item.key))"
            >
              <ToggleSwitch
                :model-value="checked.has(item.key)"
                :input-label="item.label"
                :disabled="busy"
                @click.stop
                @update:model-value="select(item.key, $event)"
              />
              <span class="selection-type">{{ item.type }}</span>
              <span class="selection-number">{{ item.row.application_number }}</span>
              <span class="selection-org">{{ item.org }}</span>
              <span class="selection-name">
                {{ item.row.work_name || item.row.attachment_name }}
                <small v-if="item.row.review && item.row.review_reason && item.row.review_reason !== reviewTitle">
                  {{ item.row.review_reason }}
                </small>
              </span>
              <button
                v-if="item.row.has_template"
                type="button"
                class="selection-download"
                :aria-label="'Скачать ' + item.label"
                :disabled="busy"
                @click.stop="download('single', item)"
              >
                Скачать
              </button>
              <span
                v-else
                class="selection-missing"
              >Нет бланка</span>
            </div>
          </template>
        </div>
      </template>
      <template v-else>
        <div class="selection-metrics">
          <div><span>Заявки</span><b>{{ totalApps }}</b></div>
          <div><span>Вложения</span><b>{{ chosen.length }}</b></div>
          <div
            v-for="[id, name] in types"
            :key="id"
          >
            <span>{{ name }}</span><b>{{ stats.totals.get(id) || 0 }}</b>
          </div>
        </div>
        <div class="selection-table">
          <table aria-label="Статистика по выбранным вложениям">
            <thead>
              <tr>
                <th scope="col">
                  Организация
                </th>
                <th scope="col">
                  Заявки
                </th>
                <th
                  v-for="[id, name] in types"
                  :key="id"
                  scope="col"
                >
                  {{ name }}
                </th>
                <th scope="col">
                  Вложения
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="[org, group] in stats.groups"
                :key="org"
              >
                <td>{{ group.name }}</td>
                <td>{{ group.apps.size }}</td>
                <td
                  v-for="[id] in types"
                  :key="id"
                >
                  {{ group.types.get(id) || 0 }}
                </td>
                <td>{{ group.total }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="selection-hint">
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            fill="none"
          >
            <path d="M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 11v5m0-9v.5" />
          </svg>
          Каждая заявка учитывается один раз. В ней может быть несколько вложений одного типа.
        </p>
      </template>
      <div class="selection-option">
        <span>Статистика в Excel</span>
        <ToggleSwitch
          v-model="withStats"
          input-label="Статистика в Excel"
          :disabled="busy"
        />
      </div>
      <p
        v-if="missing"
        class="selection-warning"
        role="status"
      >
        Для скачивания бланков исключите строки без бланка. В реестре Excel они доступны.
      </p>
    </div>
    <template
      v-if="ready"
      #actions
    >
      <span
        class="selection-notice"
        role="status"
      >{{ busy ? 'Готовим файл…' : 'Одно вложение — одна строка в реестре' }}</span>
      <button
        type="button"
        class="lk-button lk-button--ghost"
        data-testid="selection-excel"
        :disabled="busy || !chosen.length"
        @click="download('excel')"
      >
        Реестр Excel
      </button>
      <button
        type="button"
        class="lk-button lk-button--primary"
        data-testid="selection-blanks"
        :disabled="busy || !chosen.length || missing"
        @click="download('blanks')"
      >
        {{ chosen.length === 1 ? 'Скачать бланк' : 'Скачать бланки · ZIP' }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import FilterTabs from '@/components/ui/FilterTabs.vue';
import LoaderSpinner from '@/components/ui/LoaderSpinner.vue';
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue';
import { pluralRu } from '@/utils/entityCount';

const props = defineProps({
  show: Boolean,
  rows: { type: Array, default: () => [] },
  busy: Boolean,
  loading: Boolean,
  error: { type: String, default: '' },
  title: { type: String, default: 'Все типы вложений' },
  subtitle: { type: String, default: '' },
});
const emit = defineEmits(['close', 'retry', 'excel', 'blanks', 'single']);

const tabs = [{ key: 'list', label: 'Вложения' }, { key: 'stats', label: 'Статистика' }];
const page = ref('list');
const checked = ref(new Set());
const withStats = ref(true);

// Нумерация внутри заявки и типа сохраняется при ручном выборе и смене вкладки.
const numbered = computed(() => {
  const sequence = new Map();
  return props.rows.map(row => {
    const key = row.application_id + ':' + row.attachment_id;
    const typeKey = row.application_id + ':' + row.type_id;
    const n = (sequence.get(typeKey) || 0) + 1;
    sequence.set(typeKey, n);
    const type = row.type_name + ' №' + n;
    return { key, row, type, org: row.organization || 'Не указана', label: type + ' заявки ' + row.application_number };
  });
});
const found = computed(() => numbered.value.filter(item => !item.row.review));
const review = computed(() => numbered.value.filter(item => item.row.review));
const items = computed(() => [...found.value, ...review.value]);
const problem = computed(() => {
  if (props.error) return props.error;
  const keys = new Set();
  for (const { key, row } of items.value) {
    if (!row.application_id || !row.attachment_id || keys.has(key)) {
      return 'Состав вложений не удалось проверить. Загрузите список ещё раз.';
    }
    keys.add(key);
  }
  return '';
});
const ready = computed(() => props.show && !props.loading && !problem.value && props.rows.length > 0);
const reviewTitle = computed(() => {
  const reasons = review.value.map(item => item.row.review_reason);
  if (reasons.every(reason => reason === 'Похожая формулировка')) return 'Похожие формулировки';
  if (reasons.every(reason => reason === 'Похожий номер автомобиля')) return 'Похожие номера';
  if (reasons[0] && reasons.every(reason => reason === reasons[0])) return reasons[0];
  return 'Требуют проверки';
});
const chosen = computed(() => items.value.filter(item => checked.value.has(item.key)).map(item => item.row));
const totalApps = computed(() => new Set(chosen.value.map(row => row.application_id)).size);
const manualCount = computed(() => chosen.value.filter(row => row.review).length);
const allSelected = computed(() => found.value.every(item => checked.value.has(item.key)));
const missing = computed(() => chosen.value.some(row => !row.has_template));

function select(key, value) {
  if (!ready.value || props.busy) return;
  if (value) checked.value.add(key);
  else checked.value.delete(key);
}

function selectFound() {
  for (const item of found.value) checked.value.add(item.key);
}

watch([() => props.show, () => props.rows], () => {
  page.value = 'list';
  withStats.value = true;
  checked.value = new Set();
  if (props.show) selectFound();
}, { immediate: true, deep: true });

// Сохраняем столбцы найденных типов и при нулевом выборе.
const types = computed(() => new Map(items.value.map(({ row }) => [row.type_id, row.type_name])));
const stats = computed(() => {
  const groups = new Map();
  const totals = new Map();
  for (const row of chosen.value) {
    const org = row.organization || 'Не указана';
    const key = row.organization_key || org;
    if (!groups.has(key)) groups.set(key, { name: org, apps: new Set(), types: new Map(), total: 0 });
    const group = groups.get(key);
    group.apps.add(row.application_id);
    group.total++;
    group.types.set(row.type_id, (group.types.get(row.type_id) || 0) + 1);
    totals.set(row.type_id, (totals.get(row.type_id) || 0) + 1);
  }
  return { groups, totals };
});

function download(mode, item) {
  if (props.busy || !ready.value) return;
  if (mode === 'single') {
    if (item.row.has_template && items.value.includes(item)) emit('single', item.row);
    return;
  }
  if (!chosen.value.length) return;
  if (mode === 'excel') emit('excel', { rows: chosen.value, withStats: withStats.value });
  else if (!missing.value) emit('blanks', chosen.value);
}
</script>

<style scoped>
:global(.application-selection-modal) {
  --selection-tint: color-mix(in srgb, var(--accent) 5%, var(--surface));
  --selection-line: color-mix(in srgb, var(--accent) 32%, var(--border));
  font-size: 14px;
  line-height: 1.45;
  color: var(--text);
}

.selection-state {
  padding: 32px;
  color: var(--text-muted);
  text-align: center;
  overflow-wrap: anywhere;
}

.selection-state p { margin-bottom: 12px; }
.selection-body { padding: 18px 24px 0; }

.selection-heading,
.selection-tools,
.selection-quick,
.selection-option,
.selection-review {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.selection-heading {
  gap: 8px;
  margin-bottom: 14px;
}

.selection-heading > div:first-child {
  min-width: 0;
  overflow-wrap: anywhere;
}

.selection-heading strong { display: block; font-size: 16px; font-weight: 650; }
.selection-heading span { display: block; margin-top: 3px; font-size: 13px; color: var(--text-muted); }
.selection-heading .filter-tabs {
  flex: none;
  flex-wrap: nowrap;
  width: max-content;
  max-width: 100%;
  justify-content: start;
}
.selection-heading :deep(.filter-tab) { flex: none; }

.selection-tools {
  border-top: 1px solid var(--border);
  padding: 11px 1px 9px;
  min-height: 42px;
  color: var(--text-muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.selection-tools b { color: var(--text); font-weight: 600; }
.selection-quick button,
.selection-download {
  background: transparent;
  border: none;
  padding: 4px 0;
  font-size: 12px;
  font-weight: 550;
  color: var(--accent-text);
  cursor: pointer;
}

.selection-quick button:disabled,
.selection-download:disabled { color: var(--text-muted); opacity: .72; cursor: default; }
.selection-quick span { width: 1px; height: 14px; background: var(--border); }
.selection-quick button:hover:not(:disabled) { text-decoration: underline; }

.selection-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: min(max(162px, calc(92 * var(--app-vh, 1dvh) - 327px)), 493px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 1px 2px 2px;
  margin-inline: -2px;
  scrollbar-width: thin;
  scrollbar-color: var(--selection-line) transparent;
}

.selection-review {
  color: var(--text-muted);
  font-size: 12px;
  padding: 6px 3px 4px;
  flex-shrink: 0;
  flex-wrap: wrap;
  row-gap: 4px;
}
.selection-review b { font-weight: 600; }

.selection-row {
  display: grid;
  grid-template-columns: 36px 94px 116px 130px minmax(0, 1fr) 68px;
  gap: 13px;
  align-items: center;
  padding: 6px 12px;
  line-height: 1.4;
  min-height: 42px;
  font-size: 13px;
  flex-shrink: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--surface);
  cursor: pointer;
  transition: background-color .2s, border-color .2s;
}

.selection-row:focus-within { border-color: var(--accent); }
.selection-row:hover,
.selection-row.selected { border-color: var(--accent); background: var(--accent-tint); }
.selection-body[aria-busy="true"] .selection-row { cursor: default; }
.selection-type { font-weight: 600; }
.selection-number { color: var(--text-muted); font-variant-numeric: tabular-nums; }
.selection-row > span { min-width: 0; overflow-wrap: anywhere; }
.selection-name small,
.selection-missing { display: block; color: var(--text-muted); font-size: 11px; }
.selection-download {
  padding: 5px 4px;
  line-height: 1.4;
  font-weight: 500;
  border-radius: var(--radius-pill);
}
.selection-download:hover:not(:disabled) { background: var(--accent-tint); }

.selection-body .toggle-switch {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  padding: 0;
  min-height: 28px;
}

.selection-option {
  margin: 12px 0 16px;
  padding: 7px 15px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-secondary);
  font-size: 13px;
  font-weight: 500;
}

.selection-list + .selection-option { margin-top: 14px; }
.selection-warning { color: var(--text-muted); margin: 0 0 12px; font-size: 12px; }
.selection-metrics {
  display: flex;
  flex-wrap: wrap;
  background: var(--selection-tint);
  border: 1px solid var(--selection-line);
  border-radius: 17px;
  margin: 6px 0 16px;
  padding: 16px 0;
}

.selection-metrics div {
  flex: 1 1 112px;
  padding: 2px 18px;
  font-size: 13px;
  color: var(--text-muted);
  border-left: 1px solid var(--selection-line);
  min-width: 0;
  overflow-wrap: anywhere;
}

.selection-metrics div:first-child { border: 0; }
.selection-metrics b { display: block; color: var(--text); font-size: 24px; margin-top: 2px; }
.selection-metrics div:nth-child(2) b { color: var(--accent-text); }
.selection-table { overflow: auto; }
.selection-table table { width: 100%; text-align: right; font-size: 13px; border-collapse: collapse; }
.selection-table th,
.selection-table td { padding: 9px 10px; border-bottom: 1px solid var(--border); }
.selection-table th { color: var(--text-muted); background: var(--surface-2); font-weight: 600; }
.selection-table tr > :first-child { text-align: left; overflow-wrap: anywhere; }
.selection-table tr > :last-child { font-weight: 650; }

.selection-hint {
  display: flex;
  gap: 7px;
  color: var(--text-muted);
  font-size: 13px;
  align-items: flex-start;
  line-height: 1.55;
  margin: 14px 0;
}

.selection-hint svg { margin-top: 2px; flex-shrink: 0; color: var(--accent-text); }
.selection-notice {
  margin-right: auto;
  line-height: 1.4;
  color: var(--text-muted);
  font-size: 12px;
  max-width: 320px;
}

.lk-button {
  padding: 10px 17px;
  font-size: 13px;
  white-space: nowrap;
  line-height: 1.35;
  font-weight: 550;
  min-height: 38px;
}

.lk-button--ghost { border-color: var(--border); color: var(--text); }

@media (min-width: 768px) and (max-width: 1366px) {
  .selection-heading .filter-tabs { flex-wrap: nowrap !important; width: max-content !important; }
}
@media (min-width: 701px) and (max-width: 885px) {
  .selection-row { grid-template-columns: 36px 78px 110px 88px minmax(0, 1fr) 67px; gap: 8px; font-size: 12px; }
}
@media (min-width: 701px) and (max-height: 830px) {
  .selection-list { gap: 5px; }
  .selection-row { padding-block: 3px; min-height: 36px; }
  .selection-review { padding-block: 3px; }
  .selection-heading { margin-bottom: 10px; }
  .selection-list + .selection-option { margin-block: 10px 12px; }
}
@media (max-width: 700px) {
  .selection-body { padding: 14px 14px 0; }
  .selection-heading { align-items: flex-start; margin-bottom: 12px; gap: 6px; flex-wrap: wrap; }
  .selection-heading .filter-tabs { margin-top: 3px; }
  .selection-tools { flex-wrap: wrap; gap: 4px 12px; padding: 8px 0 7px; font-size: 12px; }
  .selection-quick { justify-content: flex-start; width: 100%; }
  .selection-list { max-height: clamp(138px, calc(90dvh - 354px), 333px); scroll-snap-type: y proximity; }
  .selection-row {
    grid-template-columns: 36px minmax(0, 1fr) auto;
    grid-template-rows: auto auto auto;
    border-radius: var(--radius-md);
    padding: 9px 10px;
    gap: 3px 10px;
    font-size: 12px;
    min-height: 77px;
    scroll-snap-align: start;
  }

  .selection-row .toggle-switch { grid-column: 1; grid-row: 1/4; align-self: start; margin-top: -3px; }
  .selection-type { grid-column: 2; grid-row: 1; align-self: center; }
  .selection-number { grid-column: 3; grid-row: 1; justify-self: end; font-size: 11px; }
  .selection-org { grid-column: 2; grid-row: 3; color: var(--text-muted); }
  .selection-name { grid-column: 2/4; grid-row: 2; }
  .selection-download,
  .selection-missing { grid-column: 3; grid-row: 3; justify-self: end; padding: 4px 0; margin: -4px 0; }
  .selection-option { margin: 10px 0 12px; padding: 5px 10px; font-size: 12px; }
  .selection-review { gap: 4px 10px; font-size: 11px; scroll-snap-align: start; }
  .selection-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; padding: 12px 4px; margin: 4px 0 12px; }
  .selection-metrics:has(> div:nth-child(5)),
  .selection-metrics:not(:has(> div:nth-child(4))) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .selection-metrics div { text-align: center; padding: 1px; border: 0; font-size: 11px; }
  .selection-metrics b { font-size: 20px; }
  .selection-table th,
  .selection-table td { font-size: 11px; padding: 7px 3px; }
  .selection-table table:has(th:nth-child(6)) { min-width: 480px; }
  .selection-hint { margin: 12px 0 3px; font-size: 12px; }
  :global(.application-selection-modal .base-modal__actions) { padding: 12px; gap: 6px; flex-wrap: wrap; }
  .lk-button { font-size: 12px; padding: 9px 12px; }
  .selection-notice { display: none; }
}
@media (max-width: 700px) and (max-height: 758px) {
  .selection-list { max-height: clamp(138px, calc(90dvh - 348px), 246px); }
}
@media (max-width: 600px) {
  .selection-heading strong { font-size: 15px; }
}
@media (max-width: 360px) {
  .lk-button { padding: 9px 10px; font-size: 11px; }
}
@media (prefers-reduced-motion: reduce) {
  .selection-row,
  .selection-body :deep(.toggle-switch__thumb) { transition: none; }
}
</style>
