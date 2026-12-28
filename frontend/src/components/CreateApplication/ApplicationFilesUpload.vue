<template>
  <div class="app-files">
    <div class="app-files__controls">
      <input
        ref="fileInput"
        type="file"
        multiple
        class="app-files__input"
        :accept="fileAccept"
        :disabled="busy"
        @change="onSelect"
      >
      <button
        type="button"
        class="app-files__add"
        :disabled="busy || files.length >= maxCount"
        data-testid="app-files-add"
        :title="limitsHint"
        @click="$refs.fileInput.click()"
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        ><path d="M19.5 11l-7.8 7.8a4 4 0 0 1-5.7-5.7l8-8a2.5 2.5 0 0 1 3.6 3.6l-7.6 7.6a1 1 0 0 1-1.5-1.4l6.8-6.8" /></svg>
        <span>{{ uploading ? 'Загрузка...' : 'Прикрепить' }}</span>
      </button>
      <button
        v-if="canManageDrafts"
        type="button"
        class="app-files__add"
        :disabled="busy"
        @click="openDrafts"
      >
        Файлы-черновики
      </button>
      <span
        v-if="deferUpload"
        class="app-files__quota"
        :title="limitsHint"
        data-testid="app-files-count"
      >К заявке {{ files.length }} из {{ maxCount }}<template v-if="pending.length"> · Локально {{ pending.length }} ({{ formatBytes(pendingSize) }})</template></span>
      <span
        v-if="quota"
        class="app-files__quota"
      ><template v-if="deferUpload">На сервере </template>{{ quota.usage.saved_count + quota.usage.reserved_count }} из {{ quota.limits.max_count }} · {{ formatBytes(quota.usage.saved_bytes + quota.usage.reserved_bytes) }} из {{ formatBytes(quota.limits.max_bytes) }}</span>
    </div>

    <TransitionGroup
      name="app-files-list"
      tag="div"
      class="app-files__list"
    >
      <div
        v-for="file in files"
        :key="file.id"
        class="app-files__item"
        data-testid="app-files-item"
        :title="`${file.file_name} — ${formatBytes(file.file_size)}`"
      >
        <span
          class="app-files__ext"
          :class="`app-files__ext--${kind(file)}`"
        >{{ ext(file) }}</span>
        <span class="app-files__meta">
          <span class="app-files__name">{{ file.file_name }}</span>
          <span class="app-files__size">{{ formatBytes(file.file_size) }}<template v-if="deferUpload && file.local"> · локально</template></span>
        </span>
        <button
          type="button"
          class="app-files__remove"
          aria-label="Убрать файл"
          :disabled="busy"
          @click="remove(file)"
        >
          ×
        </button>
      </div>
    </TransitionGroup>
    <ApplicationDraftFilesModal
      v-if="draftsOpened && canManageDrafts"
      :show="showDrafts"
      @close="showDrafts = false"
      @deleted="onDraftDeleted"
      @usage="onUsage"
    />
  </div>
</template>

<script>
// Сеанс не входит в буфер формы. После смены вкладки редактора ключом
// остаётся объект родителя, при закрытии формы он освобождается вместе с ней.
const bufferOwners = new WeakMap();
</script>

<script setup>
import { ref, shallowRef, toRaw, computed, watch, onMounted, onBeforeUnmount, defineAsyncComponent } from 'vue';
import { uploadApplicationFiles, deleteApplicationDraftFile, fetchApplicationDraftFiles } from '@/api/applicationFiles';
import { createApplicationCommandKey } from '@/services/applicationCommand';
import { getUploadSettings } from '@/api/settings';
import { formatBytes } from '@/utils/download';
import { useDeletionsStore } from '@/stores/deletions';
import { useAuthStore } from '@/stores/auth';

const ApplicationDraftFilesModal = defineAsyncComponent(() => import('./ApplicationDraftFilesModal.vue'));

const props = defineProps({
  maxCount: { type: Number, default: null },
  accept: { type: String, default: '' },
  deferUpload: Boolean,
  deferBuffer: { type: Object, default: null },
  disabled: Boolean,
});

const model = defineModel({ type: Array, default: () => [] });
const emit = defineEmits(['pending-change']);

// Буфер живёт только в памяти формы. В v-model попадают только подтверждённые ID.
const files = shallowRef([]);
const pending = computed(() => files.value.filter(file => file.local));
const pendingSize = computed(() => pending.value.reduce((sum, file) => sum + file.file_size, 0));
const limits = shallowRef(null);
const maxCount = computed(() => Math.min(props.maxCount ?? Infinity, limits.value?.max_count ?? props.maxCount ?? 10));
const extensions = {
  'image/jpeg': ['jpg', 'jpeg'], 'image/png': ['png'], 'image/webp': ['webp'], 'image/gif': ['gif'],
  'application/pdf': ['pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
};
const formats = computed(() => limits.value?.accepted_mime_types.flatMap(type => extensions[type] || []) ?? []);
const fileAccept = computed(() => props.accept || (limits.value
  ? [...limits.value.accepted_mime_types, ...formats.value.map(ext => '.' + ext)].join(',')
  : 'image/jpeg,image/png,image/webp,application/pdf,.docx,.xlsx'));
const limitsHint = computed(() => {
  const count = `Прикрепить файл (${files.value.length} из ${maxCount.value})`;
  if (!limits.value) return count;
  const { max_file_bytes, max_total_bytes } = limits.value;
  return `${count}. До ${formatBytes(max_file_bytes)} на файл, всего до ${formatBytes(max_total_bytes)}. ${formats.value.join(', ').toUpperCase()}`;
});

let loadingLimits;
async function loadLimits() {
  try {
    const data = (await getUploadSettings())?.application_files;
    if (active && Array.isArray(data?.accepted_mime_types) &&
      [data.max_count, data.max_file_bytes, data.max_total_bytes].every(n => Number.isSafeInteger(n) && n > 0)) {
      limits.value = data;
    }
  } catch { /* При недоступности настроек окончательную проверку выполняет сервер. */ }
}

function selectionError(rows) {
  if (rows.length > maxCount.value) return `Превышено допустимое количество файлов (${maxCount.value})`;
  const config = limits.value;
  if (!config) return '';
  let minimum = 0;
  for (const row of rows) {
    if (!row.local) {
      minimum += row.file_size || 0;
      continue;
    }
    const mime = row.mime_type.toLowerCase();
    const suffix = ext(row);
    if (!config.accepted_mime_types.includes(mime) && !formats.value.includes(suffix)) {
      return formats.value.length ? 'Допустимые форматы файлов: ' + formats.value.join(', ').toUpperCase() : 'Нет разрешённых форматов файлов';
    }
    if (row.file_size > config.max_file_bytes) return 'Размер одного файла не должен превышать ' + formatBytes(config.max_file_bytes);
    // Фотографии сервер пересчитывает после обработки.
    if (!mime.startsWith('image/') && !['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(suffix)) minimum += row.file_size;
  }
  return minimum > config.max_total_bytes ? 'Общий размер файлов заявки не должен превышать ' + formatBytes(config.max_total_bytes) : '';
}

const uploading = ref(false);
const removing = ref(false);
const busy = computed(() => props.disabled || uploading.value || removing.value);
const fileInput = ref(null);
const notifications = useDeletionsStore();
const auth = useAuthStore();
const session = computed(() => {
  const user = auth.userPayload;
  if (!user?.user_id) return null;
  return JSON.stringify([user.sid, user.session_user_id, user.user_id, user.impersonated_by, auth.impersonation?.id]);
});
const canManageDrafts = computed(() => !auth.isImpersonating);
const showDrafts = ref(false);
const draftsOpened = ref(false);
const quota = ref(null);
let active = true;
let usageSequence = 0;
let generation = 0;
let nextLocalID = 0;
let inFlight = null;

const buffer = props.deferUpload && props.deferBuffer;
function localFile(local) {
  return {
    id: `local-${++nextLocalID}`, local, file_name: local.name, file_size: local.size, mime_type: local.type,
  };
}
let upload = { session: session.value, batch: null };
if (buffer && session.value) {
  const owner = bufferOwners.get(toRaw(buffer));
  if (owner?.session === session.value && buffer.files.length) {
    files.value = buffer.files.map(localFile);
    upload = owner;
  }
}

function publishPending() {
  if (buffer) {
    bufferOwners.set(toRaw(buffer), upload);
    buffer.files = pending.value.map(file => file.local);
  }
  emit('pending-change', pending.value.length);
}

function openDrafts() { draftsOpened.value = true; showDrafts.value = true; }
function closeDrafts() { showDrafts.value = false; draftsOpened.value = false; }
watch(canManageDrafts, allowed => { if (!allowed) closeDrafts(); });
watch(session, () => {
  closeDrafts();
  quota.value = null;
  reset();
}, { flush: 'sync' });

async function refreshUsage() {
  if (!canManageDrafts.value || (props.deferUpload && !session.value)) return;
  const sequence = ++usageSequence;
  try {
    const result = await fetchApplicationDraftFiles(1, 1);
    if (active && sequence === usageSequence) quota.value = result;
  } catch { /* Модалка показывает ошибку и позволяет повторить запрос. */ }
}
function onFocus() { if (!uploading.value) refreshUsage(); }
function onDraftDeleted(id) { ++usageSequence; files.value = files.value.filter(file => file.id !== id); syncModel(); }
function onUsage(data) { ++usageSequence; quota.value = data; }
onMounted(() => {
  loadingLimits = loadLimits().finally(() => { loadingLimits = null; });
  if (buffer) publishPending();
  refreshUsage();
  window.addEventListener('focus', onFocus);
});
onBeforeUnmount(() => {
  active = false;
  ++generation;
  files.value = [];
  window.removeEventListener('focus', onFocus);
});

function onSelect(event) {
  const picked = Array.from(event.target.files || []);
  event.target.value = '';
  if (busy.value || !picked.length) return;
  if (props.deferUpload && !session.value) {
    notifications.notify({ bold: 'Для прикрепления файлов войдите в систему', type: 'error' });
    return;
  }
  const added = picked.map(localFile);
  const rows = [...files.value, ...added];
  const error = selectionError(rows);
  if (error) {
    notifications.notify({ bold: error, type: 'error' });
    return;
  }
  files.value = rows;
  if (props.deferUpload) {
    publishPending();
    return;
  }
  const current = generation;
  uploadPending().catch(error => {
    if (current !== generation) return;
    upload.batch = null;
    files.value = files.value.filter(file => !file.local);
    notifications.notify({ bold: error.message, type: 'error' });
  });
}

function hasPendingFiles() { return pending.value.length > 0; }
function uploadedIDs() { return files.value.filter(file => !file.local).map(file => file.id); }

// Выбор всегда дописывается в конец. При обрыве повторяем только прежнее начало
// очереди, даже если на вторую попытку все файлы поместились бы в одну партию.
function nextBatch() {
  if (upload.batch?.partial) {
    throw new Error('Состав неподтверждённой загрузки изменился. Проверьте файлы-черновики и уберите из формы остаток прежней партии.');
  }
  if (upload.batch) return pending.value.slice(0, upload.batch.count).map(file => file.local);
  // Оставляем запас под multipart в общем лимите API 50 МиБ.
  const batch = [];
  let bytes = 0;
  for (const file of pending.value) {
    if (batch.length && bytes + file.file_size > 40 * 1024 * 1024) break;
    batch.push(file.local);
    bytes += file.file_size;
  }
  upload.batch = { key: createApplicationCommandKey(), count: batch.length };
  return batch;
}

async function sendPending(current) {
  if (loadingLimits) await loadingLimits;
  if (current !== generation) throw new Error('Сеанс или форма изменились. Проверьте вложения');
  while (hasPendingFiles()) {
    const error = selectionError(files.value);
    if (error) throw new Error(error);
    const retry = Boolean(upload.batch);
    const batch = nextBatch();
    const saved = await uploadApplicationFiles(batch, upload.batch.key).catch(error => {
      if (current !== generation) throw new Error('Сеанс или форма изменились. Проверьте вложения');
      // Отказ валидации при повторе не исключает успеха первой попытки.
      if (!retry && [400, 413, 415, 422].includes(error.status)) upload.batch = null;
      throw error;
    });
    if (current !== generation) throw new Error('Сеанс или форма изменились. Проверьте вложения');
    const prior = uploadedIDs();
    if (!Array.isArray(saved) || saved.length !== batch.length ||
      new Set([...prior, ...saved.map(file => file?.id)]).size !== prior.length + saved.length ||
      saved.some(file => !Number.isSafeInteger(file?.id) || file.id <= 0)) {
      throw new Error('Не удалось подтвердить загрузку. Проверьте файлы-черновики');
    }
    // Фиксируем каждую успешную партию до следующего запроса.
    upload.batch = null;
    const confirmed = saved.map((file, i) => ({
      ...file, file_name: file.file_name || batch[i].name, file_size: file.file_size ?? batch[i].size,
    }));
    files.value = [...files.value.filter(file => !file.local), ...confirmed, ...pending.value.slice(batch.length)];
    syncModel();
    if (props.deferUpload) publishPending();
  }
  return uploadedIDs();
}

function uploadPending() {
  if (inFlight) return inFlight;
  if (!active || (props.deferUpload && !session.value)) return Promise.reject(new Error('Сеанс недоступен. Войдите снова'));
  if (removing.value) return Promise.reject(new Error('Дождитесь удаления файла'));
  if (!hasPendingFiles()) return Promise.resolve(uploadedIDs());
  const current = generation;
  uploading.value = true;
  inFlight = sendPending(current).finally(() => {
    if (current !== generation) return;
    inFlight = null;
    uploading.value = false;
    refreshUsage();
  });
  return inFlight;
}

async function remove(file) {
  if (busy.value) return;
  if (file.local) {
    const batch = upload.batch;
    if (batch && pending.value.slice(0, batch.count).includes(file)) {
      batch.partial = true;
      if (--batch.count === 0) upload.batch = null;
    }
    files.value = files.value.filter(row => row.id !== file.id);
    publishPending();
    return;
  }
  const current = generation;
  removing.value = true;
  try {
    await deleteApplicationDraftFile(file.id);
    if (current === generation) onDraftDeleted(file.id);
  } catch (error) {
    if (current === generation) notifications.notify({ bold: error.message, type: 'error' });
  } finally {
    if (current === generation) {
      removing.value = false;
      refreshUsage();
    }
  }
}


/** Расширение для плашки: без точки и не длиннее четырёх букв, иначе плитка распухает. */
function ext(file) {
  const raw = (file.file_name.split('.').pop() || '').toLowerCase();
  return raw.length > 4 || raw === file.file_name.toLowerCase() ? 'файл' : raw;
}

/** Семейство формата по расширению имени: офисные типы по сигнатуре неразличимы. */
function kind(file) {
  const byName = {
    xlsx: 'sheet', xls: 'sheet', csv: 'sheet',
    docx: 'doc', doc: 'doc',
    pdf: 'pdf',
    png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image',
    pptx: 'slides', ppt: 'slides',
  }[(file.file_name.split('.').pop() || '').toLowerCase()];
  if (byName) return byName;

  if ((file.mime_type || '').startsWith('image/')) return 'image';
  if (file.mime_type === 'application/pdf') return 'pdf';
  if (/sheet|excel/.test(file.mime_type || '')) return 'sheet';
  return 'other';
}

function syncModel() {
  model.value = uploadedIDs();
}

// У родителя могут остаться ID после неудачной подачи и повторного монтажа.
watch(model, ids => {
  if (!props.deferUpload) return;
  const known = new Map(files.value.map(file => [file.id, file]));
  const valid = [...new Set((ids || []).filter(id => Number.isSafeInteger(id) && id > 0))];
  files.value = [
    ...valid.map(id => known.get(id) || { id, file_name: `Файл №${id}` }),
    ...pending.value,
  ];
}, { immediate: true });

function reset() {
  ++generation;
  ++usageSequence;
  upload = { session: session.value, batch: null };
  inFlight = null;
  uploading.value = false;
  removing.value = false;
  files.value = [];
  if (fileInput.value) fileInput.value.value = '';
  model.value = [];
  if (props.deferUpload) publishPending();
  refreshUsage();
}

defineExpose({ reset, uploadPending, hasPendingFiles });
</script>

<style scoped>
.app-files {
    display: flex;
    align-items: stretch;
    flex-direction: column;
    width: 100%;
    flex-wrap: wrap;
    gap: 6px;
}



.app-files__controls {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
}

.app-files__quota { font-size: 10px; color: var(--text-muted); }

/* Кнопка компактная: она лишь открывает выбор файла и не должна спорить по весу
   с «Отправить заявку» в той же колонке. */
.app-files__add {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--text-muted);
    font-size: 11px;
    line-height: 16px;
    cursor: pointer;
}

.app-files__add:hover:not(:disabled) {
    color: var(--text);
    border-color: var(--text-muted);
}

.app-files__add:disabled {
    opacity: 0.5;
    cursor: default;
}

.app-files__input {
    display: none;
}


.app-files__list {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr));
    gap: 6px;
    width: 100%;
}

.app-files__item {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-width: 0;
    padding: 3px 8px 3px 4px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface);
}

.app-files__ext {
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    /* Четыре буквы (xlsx, docx, pptx) должны помещаться в плашку целиком:
       при 10px они не влезали и обрезались. */
    font-size: 8px;
    font-weight: 700;
    letter-spacing: -0.2px;
    text-transform: uppercase;
    color: #fff;
    background: var(--text-muted);
}

.app-files__ext--pdf { background: #c0392b; }
.app-files__ext--image { background: #2e86c1; }
.app-files__ext--sheet { background: #1e8449; }
.app-files__ext--doc { background: #2874a6; }
.app-files__ext--slides { background: #d35400; }

.app-files__meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
}

.app-files__name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
}

.app-files__size {
    font-size: 11px;
    color: var(--text-muted);
    white-space: nowrap;
}

.app-files__remove {
    flex-shrink: 0;
    border: none;
    background: none;
    cursor: pointer;
    font-size: 18px;
    line-height: 1;
    color: var(--text-muted);
    padding: 0 2px;
}

.app-files__remove:hover:not(:disabled) {
    color: var(--danger-text);
}

/* Только transform и opacity: список живёт внутри формы, дёргать её высоту нельзя. */
.app-files-list-enter-active,
.app-files-list-leave-active {
    transition: opacity 200ms ease, transform 200ms ease;
}

.app-files-list-enter-from,
.app-files-list-leave-to {
    opacity: 0;
    transform: translateY(-4px);
}
</style>
