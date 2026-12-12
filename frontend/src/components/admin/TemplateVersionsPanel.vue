<template>
  <section
    class="versions"
    aria-label="Версии бланка"
    :aria-busy="busy"
  >
    <h3 class="versions__title">
      Версии бланка
    </h3>
    <p
      v-if="fileName"
      class="versions__file"
      :title="fileName"
    >
      {{ fileName }}
    </p>
    <p
      v-if="!templates.length"
      role="status"
    >
      {{ busy ? 'Загрузка версий…' : 'Сохранённых версий пока нет' }}
    </p>
    <article
      v-for="item in templates"
      :key="item.id"
      class="versions__row"
      :aria-label="`Версия ${item.id}`"
      :aria-current="item.id === currentId ? 'true' : null"
    >
      <header class="versions__heading">
        <strong>Версия {{ item.id }}</strong>
        <Badge
          class="versions__badge"
          :variant="item.is_active ? 'success' : 'neutral'"
        >
          {{ item.is_active ? 'Действует' : item.is_draft ? 'Черновик' : 'Предыдущая' }}
        </Badge>
      </header>
      <p class="versions__meta">
        {{ [formatMomentDate(item.created_at), mappingCount(item)].filter(Boolean).join(' · ') }}
      </p>
      <div class="versions__actions">
        <button
          type="button"
          class="lk-button versions__link"
          :disabled="busy"
          @click="emit('open', item)"
        >
          {{ item.is_draft && !item.is_active ? 'Продолжить' : 'Открыть' }}
        </button>
        <button
          type="button"
          class="lk-button versions__link"
          aria-label="Скачать"
          :title="`Скачать ${item.original_file_name || 'бланк'}`"
          :disabled="busy"
          @click="emit('download', item)"
        >
          <AppIcon
            name="download"
            class="versions__icon"
            :size="17"
          />
          <span class="versions__label">Скачать</span>
        </button>
        <button
          v-if="!item.is_active"
          type="button"
          class="lk-button versions__link"
          :disabled="busy"
          @click="ask('activate', item)"
        >
          {{ enabled && active && !item.is_draft ? 'Вернуть' : 'Включить' }}
        </button>
        <button
          v-if="!item.is_active"
          type="button"
          class="lk-button versions__link versions__link--danger"
          aria-label="Удалить"
          title="Удалить"
          :disabled="busy"
          @click="ask('delete', item)"
        >
          <AppIcon
            name="delete"
            class="versions__icon"
            :size="17"
          />
          <span class="versions__label">Удалить</span>
        </button>
      </div>
    </article>
    <BaseModal
      :show="!!target"
      :title="dialogTitle"
      width="565px"
      :z-index="1010"
      @close="pending = null"
    >
      <div
        v-if="target"
        class="version-confirm"
      >
        <template v-if="deleting">
          Версия {{ target.id }} и её настройки будут удалены.
          <template v-if="active && enabled">
            Сейчас используется версия {{ active.id }}. Она останется без изменений.
          </template>
        </template>
        <template v-else>
          Новые бланки будут заполняться по выбранной версии.
          <template v-if="active">
            Версия {{ active.id }} останется в истории.
          </template>
          <dl class="version-confirm__comparison">
            <div>
              <dt>Сейчас</dt>
              <dd>{{ enabled && active ? summary(active) : 'Генерация выключена' }}</dd>
            </div>
            <div>
              <dt>После переключения</dt>
              <dd>{{ summary(target) }}</dd>
            </div>
          </dl>
        </template>
      </div>
      <template #actions>
        <button
          type="button"
          class="lk-button lk-button--ghost version-confirm__button"
          @click="pending = null"
        >
          Отмена
        </button>
        <button
          v-if="target"
          type="button"
          class="lk-button version-confirm__button"
          :class="deleting ? 'lk-button--danger-solid' : 'lk-button--primary'"
          :disabled="busy"
          @click="confirmAction"
        >
          {{ deleting ? deleteLabel : `Включить версию ${target.id}` }}
        </button>
      </template>
    </BaseModal>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import AppIcon from '@/components/icons/AppIcon.vue';
import Badge from '@/components/ui/Badge.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import { formatMomentDate } from '@/utils/datetime';
import { pluralRu } from '@/utils/entityCount';

const props = defineProps({
  templates: { type: Array, required: true },
  busy: Boolean,
  currentId: { type: Number, default: null },
  enabled: Boolean,
});
const emit = defineEmits(['open', 'download', 'activate', 'delete']);

const active = computed(() => props.templates.find(item => item.is_active));
const fileName = computed(() => {
  const opened = props.templates.find(item => item.id === props.currentId);
  return (opened || active.value || props.templates[0])?.original_file_name;
});

function mappingCount(item) {
  const count = item.mappings?.length ?? 0;
  return `${count} ${pluralRu(count, ['привязка', 'привязки', 'привязок'])}`;
}

function summary(item) {
  return `Версия ${item.id} · ${mappingCount(item)}`;
}

const pending = ref(null);
const deleting = computed(() => pending.value?.action === 'delete');
const target = computed(() => {
  if (!pending.value) return null;
  const item = props.templates.find(row => row.id === pending.value.id);
  if (!item || item.is_active || item.is_draft !== pending.value.draft) return null;
  return item;
});
const deleteLabel = computed(() => target.value?.is_draft ? 'Удалить черновик' : 'Удалить версию');
const dialogTitle = computed(() => {
  if (!target.value) return '';
  if (deleting.value) return `${deleteLabel.value}?`;
  return props.enabled && active.value && !target.value.is_draft
    ? `Вернуться к версии ${target.value.id}?`
    : `Включить версию ${target.value.id}?`;
});

// При обновлении списка нельзя переносить подтверждение на другую действующую версию.
watch([() => active.value?.id, () => props.enabled], () => {
  pending.value = null;
});
watch(target, item => {
  if (!item) pending.value = null;
});

function ask(action, item) {
  if (!props.busy && !item.is_active) {
    pending.value = { action, id: item.id, draft: item.is_draft };
  }
}

function confirmAction() {
  if (props.busy || !target.value) return;
  const { action } = pending.value;
  const item = target.value;
  pending.value = null;
  emit(action, item);
}
</script>

<style scoped>
.versions {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: clamp(14px, 2vw, 24px);
  background: var(--surface);
  color: var(--text);
  font-size: 14px;
  container-type: inline-size;
}
.versions__title {
  margin: 0 0 8px;
  font-size: 19px;
  line-height: 1.25;
}
.versions__file {
  margin: 0 0 22px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--text-muted);
}
.versions__row {
  padding: 19px 0 14px;
  border-top: 1px solid var(--border);
}
.versions__heading, .versions__actions, .version-confirm__comparison > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.versions__badge {
  padding: 6px 10px;
  font-weight: 600;
  border-color: transparent;
}
.versions__meta {
  margin: 7px 0 9px;
  color: var(--text-muted);
  font-size: 13px;
}
.versions__actions {
  justify-content: flex-start;
  gap: clamp(8px, 5cqi, 18px);
}
.versions__link {
  padding: 5px 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--accent-text);
  font-size: 14px;
  font-weight: 600;
}
.versions__link:hover:not(:disabled) { text-decoration: underline; }
.versions__link--danger { color: var(--danger-text); }
.versions__icon { display: none; }
.version-confirm {
  padding: 18px 26px 26px;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.6;
}
.version-confirm__comparison {
  margin: 18px 0 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.version-confirm__comparison > div { padding: 9px 14px; }
.version-confirm__comparison > div + div { border-top: 1px solid var(--border); }
.version-confirm__comparison dd {
  margin: 0;
  font-weight: 700;
  font-size: 13px;
  text-align: right;
}
@container (max-width: 348px) {
  .versions__actions { gap: 8px; }
  .versions__link { min-width: 32px; min-height: 36px; font-size: 13px; }
  .versions__label { display: none; }
  .versions__icon { display: block; }
}
@media (max-width: 520px) {
  .version-confirm { padding: 16px; }
  .version-confirm__comparison > div { display: block; }
  .version-confirm__comparison dd { text-align: left; }
  .version-confirm__button { font-size: 12px; padding: 10px; }
}
</style>
