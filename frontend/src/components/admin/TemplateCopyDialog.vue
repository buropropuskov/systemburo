<template>
  <BaseModal
    :show="true"
    :title="preview ? 'Перенос привязок' : 'Скопировать привязки'"
    width="min(565px, 92vw)"
    :z-index="1100"
    content-class="template-copy-dialog"
    @close="emit('close')"
  >
    <div class="copy-body">
      <template v-if="!preview">
        <p>Выберите, откуда взять настройки для текущего черновика.</p>
        <h4>Источник</h4>
        <BaseDropdown
          v-model="selectedId"
          :options="options"
          label-key="label"
          value-key="template_id"
          :placeholder="loading ? 'Загрузка…' : 'Выберите бланк'"
          searchable
          teleport
          :menu-z-index="2100"
          :disabled="loading || !options.length"
          data-testid="copy-source-select"
        />
        <p
          v-if="error"
          role="alert"
        >
          {{ error }}
          <button
            v-if="!options.length"
            type="button"
            class="lk-button lk-button--ghost"
            @click="loadSources"
          >
            Повторить
          </button>
        </p>
        <p v-else-if="!loading && !options.length">
          Других бланков с привязками нет.
        </p>

        <h4>Текущие привязки</h4>
        <div
          class="copy-modes"
          role="group"
          aria-label="Текущие привязки"
        >
          <button
            type="button"
            :aria-pressed="!replace"
            :disabled="loading"
            data-testid="copy-append"
            @click="replace = false"
          >
            Дополнить
          </button>
          <button
            type="button"
            :aria-pressed="replace"
            :disabled="loading"
            data-testid="copy-replace"
            @click="replace = true"
          >
            Заменить все
          </button>
        </div>
        <p>{{ replace ? 'Текущие привязки в черновике будут заменены.' : 'Совпадающие привязки будут пропущены.' }}</p>
        <ToggleSwitch
          v-model="copyParams"
          :disabled="loading"
          data-testid="copy-params"
        >
          Перенести границы списков и разделитель
        </ToggleSwitch>
      </template>

      <template v-else>
        <p>Из бланка «{{ selected.label }}» в текущий черновик.</p>
        <dl
          class="copy-summary"
          data-testid="copy-preview"
          aria-live="polite"
        >
          <div v-if="replace">
            <dt>Будут заменены</dt><dd>{{ mappings.length }}</dd>
          </div>
          <div>
            <dt>Будут добавлены</dt><dd>{{ preview.added }}</dd>
          </div>
          <div v-if="!replace">
            <dt>Уже есть в черновике</dt><dd>{{ preview.existing }}</dd>
          </div>
          <div v-if="preview.repeated">
            <dt>Повторы в источнике</dt><dd>{{ preview.repeated }}</dd>
          </div>
          <div v-if="preview.foreign">
            <dt>Пропущено из других списков</dt><dd>{{ preview.foreign }}</dd>
          </div>
          <div v-if="preview.unmatched">
            <dt>Дополнительные поля без пары</dt><dd>{{ preview.unmatched }}</dd>
          </div>
          <div>
            <dt>Границы и разделитель</dt>
            <dd>{{ preview.action }}</dd>
          </div>
        </dl>
        <p v-if="preview.warnings.length">
          {{ preview.warnings.join(' ') }}
        </p>
        <p v-if="preview.conflict">
          {{ preview.conflict }}
        </p>
        <p v-else-if="!canApply">
          {{ replace ? 'Нет подходящих привязок для замены.' : 'Нет изменений для переноса.' }}
        </p>
      </template>
    </div>

    <template #actions>
      <button
        type="button"
        class="lk-button lk-button--ghost"
        data-testid="copy-cancel"
        @click="preview ? preview = null : emit('close')"
      >
        {{ preview ? 'Назад' : 'Отмена' }}
      </button>
      <button
        v-if="!preview"
        type="button"
        class="lk-button lk-button--primary"
        :disabled="loading || !selected"
        data-testid="copy-compare"
        @click="compare"
      >
        {{ loading && selected ? 'Сверяем…' : 'Сверить' }}
      </button>
      <button
        v-else
        type="button"
        class="lk-button lk-button--primary"
        :disabled="!canApply"
        data-testid="copy-apply"
        @click="emit('apply', preview.draft)"
      >
        {{ applyLabel }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { listTemplateSources, listTemplates, listCustomFields } from '@/api/attachment-templates';
import BaseDropdown from '@/components/ui/BaseDropdown.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue';
import { pluralRu } from '@/utils/entityCount';
import { address, col, isItem, itemStart, row, validRow } from './templateBindingRows';

const props = defineProps({
  uniqueAttachmentId: { type: Number, required: true },
  currentId: { type: Number, default: 0 },
  attachmentType: { type: String, required: true },
  mappings: { type: Array, required: true },
  fieldGroups: { type: Array, required: true },
  form: { type: Object, required: true },
  separator: { type: String, required: true },
});
const emit = defineEmits(['close', 'apply']);
const options = ref([]);
const selectedId = ref(null);
const selected = computed(() => options.value.find(s => s.template_id === selectedId.value));
const replace = ref(false);
const copyParams = ref(true);
const loading = ref(false);
const error = ref('');
const preview = ref(null);
const canApply = computed(() => preview.value && !preview.value.conflict && (preview.value.added > 0
  || (!replace.value && preview.value.paramsChanged)));
const applyLabel = computed(() => {
  if (replace.value) return 'Заменить все';
  const n = preview.value.added;
  return n ? `Добавить ${n} ${pluralRu(n, ['привязку', 'привязки', 'привязок'])}` : 'Перенести параметры';
});

// Любая правка черновика делает ранее показанную сводку неактуальной.
watch(props, () => { preview.value = null; }, { deep: true });
watch(selectedId, () => { error.value = ''; });
onMounted(loadSources);

async function loadSources() {
  loading.value = true;
  error.value = '';
  try {
    const sources = await listTemplateSources();
    const sorted = [...sources].sort((a, b) => a.template_id - b.template_id);
    options.value = sorted.map(s => {
      const name = s.attachment_name || s.original_file_name || 'Бланк';
      return { ...s, label: `${name} · версия ${s.template_id}` };
    }).filter(s => s.template_id !== props.currentId && s.mappings_count > 0)
      .sort((a, b) => Number(b.unique_attachment_id === props.uniqueAttachmentId)
        - Number(a.unique_attachment_id === props.uniqueAttachmentId) || b.template_id - a.template_id);
  } catch {
    error.value = 'Не удалось получить список бланков.';
  } finally {
    loading.value = false;
  }
}

async function compare() {
  if (loading.value || !selected.value) return;
  const { unique_attachment_id: id, template_id: templateId } = selected.value;
  loading.value = true;
  error.value = '';
  try {
    const templates = await listTemplates(id);
    const source = templates.find(t => t.id === templateId);
    if (!source?.mappings?.length) {
      error.value = 'Бланк удалён или в нём больше нет привязок. Выберите другой источник.';
      return;
    }
    const fields = source.mappings.some(m => m.field_path.startsWith('custom.'))
      ? await listCustomFields(id) : [];
    preview.value = compareDraft(source, fields);
  } catch {
    error.value = 'Не удалось сверить привязки. Попробуйте ещё раз.';
  } finally {
    loading.value = false;
  }
}

function normalize(label) {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

function sourceRanges(source, secondary) {
  const {
    list_start_row: start = 0, list_end_row: end = 0, max_list_rows: max = 0,
    items_list_start_row: first = 0, items_list_end_row: last = 0, items_max_list_rows: limit = 0,
  } = source;
  // Нулевой основной список допустим. Неполные границы источника не заменяют настройки черновика.
  const hasMain = start !== 0 || end !== 0 || max !== 0;
  const main = validRow(start) && validRow(end) && end >= start
    && (max === 0 || (validRow(max) && max <= end - start + 1));
  const hasItems = secondary && source.mappings.some(isItem);
  const legacy = validRow(first) && validRow(last) && last >= first ? last - first + 1 : 0;
  const size = limit === 0 ? legacy : limit;
  const warnings = [];
  const form = { ...props.form };
  const invalidMain = hasMain && !main;
  const copy = copyParams.value && !invalidMain;
  if (copyParams.value && invalidMain) {
    warnings.push('В источнике неверно заданы строки основного списка. Границы и разделитель останутся прежними.');
  }
  if (copy && main) {
    form.listStartRow = start;
    form.listEndRow = end;
    form.maxListRows = max || end - start + 1;
  }
  const copyItems = copy && hasItems && validRow(size);
  if (copyItems) {
    form.itemsMaxListRows = size;
  } else if (copy && hasItems && (limit !== 0 || first !== 0 || last !== 0)) {
    warnings.push('В источнике неверно заданы строки таблицы ТМЦ. Её размер останется прежним.');
  } else if (copy && main && !hasItems && replace.value && secondary && form.itemsMaxListRows) {
    form.itemsMaxListRows = 0;
    warnings.push('В источнике нет привязок ТМЦ. При замене настройка второй таблицы будет удалена.');
  }
  if (hasItems && !form.itemsMaxListRows) {
    warnings.push('Привязки ТМЦ пропущены. В черновике не задан размер таблицы ТМЦ.');
  }
  const params = copy && (main || copyItems);
  let action = params ? 'Перенести' : 'Оставить';
  if (copyItems && !main) action = 'Только ТМЦ и разделитель';
  if (copy && main && hasItems && !copyItems) action = 'Основной список и разделитель';
  const separator = params ? source.concat_separator ?? ', ' : props.separator;
  const paramsChanged = separator !== props.separator || Object.keys(form).some(k => form[k] !== props.form[k]);
  return { form, separator, action, paramsChanged, warnings };
}

function itemsConflict(form, mappings) {
  if (!form.itemsMaxListRows) return '';
  // При сохранении сервер отсчитывает строки от верхней привязки ТМЦ в итоговом наборе.
  const start = itemStart(mappings);
  if (!start) {
    return replace.value
      ? 'После замены у таблицы ТМЦ останется размер, но не будет привязок. Вернитесь и выберите «Дополнить».'
      : '';
  }
  const end = start + form.itemsMaxListRows - 1;
  if (!validRow(end) || mappings.some(m => isItem(m) && row(m.cell_ref) > end)) {
    return 'Привязки ТМЦ выходят за границы таблицы. Проверьте её размер.';
  }
  if (start <= form.listEndRow && end >= form.listStartRow) {
    return 'Таблица ТМЦ пересекается с основным списком. Проверьте границы таблиц.';
  }
  // В пределах одной таблицы совмещать можно только обычные поля в одной ячейке.
  const occupied = new Map();
  for (const mapping of mappings) {
    const cell = address(mapping.cell_ref);
    const line = row(cell);
    if (line < start || line > end) continue;
    const column = col(cell);
    const previous = occupied.get(column);
    if (previous && (previous.list || mapping.is_list_field || previous.cell !== cell)) {
      return `В столбце ${column} таблицы ТМЦ привязки перекрывают друг друга. Выберите для одного из полей другой столбец.`;
    }
    occupied.set(column, { cell, list: mapping.is_list_field });
  }
  return '';
}

function compareDraft(source, fields) {
  const labels = new Map(fields.map(f => [`custom.${f.id}`, normalize(f.label)]));
  const targets = new Map();
  for (const field of props.fieldGroups.flatMap(g => g.fields)) {
    if (!field.path.startsWith('custom.')) continue;
    const name = normalize(field.label);
    // При совпадении названий у нескольких полей выбирать наугад нельзя.
    if (name) targets.set(name, targets.has(name) ? null : field.path);
  }

  const secondary = props.attachmentType === 'people' || props.attachmentType === 'cars';
  const { form, separator, action, paramsChanged, warnings } = sourceRanges(source, secondary);
  const mappings = replace.value ? [] : props.mappings.map(m => ({ ...m }));
  const current = new Set(mappings.map(m => `${m.cell_ref}|${m.field_path}`));
  const seen = new Set();
  const prefix = { people: 'employee.', cars: 'car.', items: 'item.' }[props.attachmentType];
  const result = {
    draft: { mappings, form, separator }, action, paramsChanged, warnings,
    added: 0, existing: 0, repeated: 0, unmatched: 0, foreign: 0,
  };

  for (const m of source.mappings) {
    let path = m.field_path;
    if (path.startsWith('custom.')) {
      path = targets.get(labels.get(path));
      if (!path) {
        result.unmatched++;
        continue;
      }
    } else if (m.is_list_field && (!prefix || !path.startsWith(prefix))) {
      // В смешанном бланке есть отдельный диапазон для имущества.
      if (!(prefix && path.startsWith('item.') && form.itemsMaxListRows > 0)) {
        result.foreign++;
        continue;
      }
    }
    const key = `${m.cell_ref}|${path}`;
    if (seen.has(key)) {
      result.repeated++;
      continue;
    }
    seen.add(key);
    if (current.has(key)) {
      result.existing++;
      continue;
    }
    mappings.push({ cell_ref: m.cell_ref, field_path: path, is_list_field: m.is_list_field });
    result.added++;
  }
  if (secondary) result.conflict = itemsConflict(form, mappings);
  return result;
}
</script>

<style scoped>
.copy-body {
  padding: 19px 26px 26px;
  font-size: 14px;
  overflow-wrap: anywhere;
}
.copy-body p {
  margin: 0 0 20px;
  color: var(--text-muted);
  line-height: 1.55;
}
.copy-body h4 {
  margin: 21px 0 10px;
  font-size: 14px;
}
.copy-summary + p,
.copy-body :deep(.base-dropdown) + p { margin: 10px 0 0; }
.copy-modes {
  display: flex;
  gap: 5px;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 30px;
  background: var(--surface-2);
  margin: 16px 0 21px;
}
.copy-modes button {
  flex: 1;
  background: transparent;
  border: 0;
  color: var(--text-muted);
  font: inherit;
  font-weight: 550;
  padding: 9px 8px;
  border-radius: 24px;
  cursor: pointer;
}
.copy-modes button[aria-pressed="true"] {
  color: var(--accent-text);
  background: var(--accent-tint-solid);
  font-weight: 650;
}
.copy-summary {
  margin: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.copy-summary div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 40px;
  padding: 0 15px;
  gap: 10px;
}
.copy-summary div + div { border-top: 1px solid var(--border); }
.copy-summary dd {
  margin: 0;
  font-weight: 650;
  color: var(--text-muted);
}
.copy-modes button,
.lk-button { font-size: 13px; white-space: nowrap; }
.lk-button { padding-inline: 15px; }
@media (max-width: 480px) {
  .copy-body { padding: 14px 16px 18px; }
  .copy-modes button, .lk-button { padding-inline: 6px; font-size: 12px; }
}
</style>
