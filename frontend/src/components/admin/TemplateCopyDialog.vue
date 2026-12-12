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
            <dd>{{ preview.params ? 'Перенести' : 'Оставить' }}</dd>
          </div>
        </dl>
        <p v-if="copyParams && !preview.params">
          В источнике неверно заданы строки списка. Границы и разделитель останутся прежними.
        </p>
        <p v-if="!canApply">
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
const canApply = computed(() => preview.value && (preview.value.added > 0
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

function compareDraft(source, fields) {
  const labels = new Map(fields.map(f => [`custom.${f.id}`, normalize(f.label)]));
  const targets = new Map();
  for (const field of props.fieldGroups.flatMap(g => g.fields)) {
    if (!field.path.startsWith('custom.')) continue;
    const name = normalize(field.label);
    // При совпадении названий у нескольких полей выбирать наугад нельзя.
    if (name) targets.set(name, targets.has(name) ? null : field.path);
  }

  const params = copyParams.value && source.list_start_row >= 1 && source.list_end_row >= source.list_start_row;
  const form = { ...props.form };
  if (params) {
    const itemsRows = source.items_list_start_row > 0 && source.items_list_end_row >= source.items_list_start_row
      ? source.items_list_end_row - source.items_list_start_row + 1 : 0;
    form.listStartRow = source.list_start_row;
    form.listEndRow = source.list_end_row;
    form.maxListRows = source.max_list_rows || source.list_end_row - source.list_start_row + 1;
    form.itemsMaxListRows = source.items_max_list_rows || itemsRows;
  }
  const separator = params ? source.concat_separator ?? ', ' : props.separator;
  const paramsChanged = separator !== props.separator || Object.keys(form).some(k => form[k] !== props.form[k]);
  const mappings = replace.value ? [] : props.mappings.map(m => ({ ...m }));
  const current = new Set(mappings.map(m => `${m.cell_ref}|${m.field_path}`));
  const seen = new Set();
  const prefix = { people: 'employee.', cars: 'car.', items: 'item.' }[props.attachmentType];
  const result = {
    draft: { mappings, form, separator }, params, paramsChanged,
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
