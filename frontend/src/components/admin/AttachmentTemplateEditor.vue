<script setup>
import { ref, shallowRef, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import LoaderSpinner from '@/components/ui/LoaderSpinner.vue'
import BaseModal from '@/components/ui/BaseModal.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import AppIcon from '@/components/icons/AppIcon.vue'
import { useDeletionsStore } from '@/stores/deletions'
import {
  listTemplates, getTemplateFields, getTemplateFileByID, setActiveTemplate,
  deactivateAllTemplates, deleteTemplateByID, saveBlobAs,
} from '@/api/attachment-templates'
import { saveTemplateVersion, previewTemplateVersion } from '@/api/templateVersions'
import { isAttachmentAvailable } from '@/api/attachments'
import TemplateBindingsPanel from './TemplateBindingsPanel.vue'
import TemplateReviewPanel from './TemplateReviewPanel.vue'
import TemplateVersionsPanel from './TemplateVersionsPanel.vue'
import TemplateCopyDialog from './TemplateCopyDialog.vue'
import XlsxViewer from './XlsxViewer.vue'
import TemplateLinkLines from './TemplateLinkLines.vue'

const props = defineProps({
  show: Boolean,
  uniqueAttachmentId: { type: Number, required: true },
  attachmentType: { type: String, required: true },
  attachmentName: { type: String, default: '' },
})
const emit = defineEmits(['close'])
const notifications = useDeletionsStore()
const templates = ref([])
const fields = ref([])
const current = ref(null)
const active = computed(() => templates.value.find(t => t.is_active))
const versionsUnknown = ref(false)
const activeId = computed(() => versionsUnknown.value ? null : active.value?.id || 0)
const sheet = shallowRef(null)
const sample = shallowRef(null)
const file = shallowRef(null)
// После потери исходника первый результат замены всегда отдельный черновик.
const sourceIssue = ref('')
const needsSource = computed(() => Boolean(sourceIssue.value) && !(sourceIssue.value === 'missing' && file.value))
const canReplace = computed(() => !sourceIssue.value || sourceIssue.value === 'missing')
const replacement = shallowRef(null)
const fileInput = ref(null)
const keep = ref(true)
const separator = ref(', ')
const form = ref({})
const mappings = ref([])
const mode = ref('edit')
const dialog = ref('')
const lines = ref(false)
const menu = ref(false)
const more = ref(null)
const opening = ref(false)
const busy = ref(false)
const error = ref('')
const loadError = ref('')
const previewError = ref('')
const long = ref(false)
const start = ref(false)
const activeCell = ref('')
const highlight = ref(null)
const panel = ref(null)
const viewer = ref(null)
const baseline = ref('')
const mobileSheet = ref(false)
const serial = ref(0)
const changingRange = computed(() => !!panel.value?.rangeOpen)
const previous = shallowRef(null)
function finishRange() {
  if (!changingRange.value) return true
  mobileSheet.value = false
  report('Примените границы списка или нажмите «Отмена» в настройках списка')
  return false
}
let generation = 0
onBeforeUnmount(() => { generation++ })

const name = computed(() => file.value?.name || current.value?.original_file_name || 'Бланк.xlsx')
const key = computed(() => JSON.stringify([form.value, mappings.value, separator.value]))
const dirty = computed(() => Boolean(file.value) || baseline.value !== key.value)
const editing = computed(() => mode.value === 'all' || mode.value === 'edit')
const ready = computed(() => Boolean(sheet.value))
const loading = computed(() => opening.value || (busy.value && !ready.value && mode.value !== 'history'))

// Подтверждение относится к той версии, которую видел пользователь при открытии.
watch(activeId, () => {
  if (dialog.value === 'disable' || dialog.value === 'save') dialog.value = ''
}, { flush: 'sync' })

watch(menu, (shown, _, onCleanup) => {
  if (!shown) return
  // BaseModal handles the backdrop and Escape. Dismiss on any other control
  // before its own handler runs, including focus changes made with Tab.
  const dismiss = event => {
    const trigger = more.value
    if (!trigger || event.composedPath().includes(trigger)) return
    if (event.type === 'pointerdown' && event.target.classList?.contains('base-modal-overlay')) return
    menu.value = false
  }
  document.addEventListener('pointerdown', dismiss, true)
  document.addEventListener('focusin', dismiss, true)
  onCleanup(() => {
    document.removeEventListener('pointerdown', dismiss, true)
    document.removeEventListener('focusin', dismiss, true)
  })
})
const status = computed(() => {
  if (versionsUnknown.value) return 'Обновите версии'
  if (changingRange.value) return 'Примените границы списка или отмените изменение'
  if (current.value?.is_draft && !dirty.value) return 'Черновик · ' + (activeId.value ? 'действует версия ' + activeId.value : 'генерация выключена')
  if (!activeId.value) return 'Нет действующей версии'
  const note = dirty.value ? 'Есть изменения · ' : ''
  return note + 'Действует версия ' + activeId.value
})
const compactStatus = computed(() => {
  if (versionsUnknown.value) return status.value
  if (dirty.value) return 'Изменено'
  if (current.value?.is_draft) return 'Черновик'
  return activeId.value ? 'Версия ' + activeId.value : 'Выкл.'
})
const sampleCounts = computed(() => {
  const { maxListRows, listStartRow, listEndRow, itemsMaxListRows } = form.value
  const n = maxListRows || listEndRow - listStartRow + 1
  const count = long.value ? Math.min(200, Math.max(71, n + 1)) : 3
  const items = long.value ? Math.min(200, Math.max(10, itemsMaxListRows + 1)) : 2
  return { count, items_count: itemsMaxListRows ? items : 0 }
})
const labels = computed(() => {
  const dict = new Map(fields.value.flatMap(g => g.fields.map(f => [f.path, f.label])))
  return mappings.value.map(m => ({ ...m, fieldLabel: dict.get(m.field_path) || 'Недоступное поле' }))
})
const colorMap = computed(() => new Map(mappings.value.map(m => [m.cell_ref, '#515de2'])))
const modalNotes = {
  disable: 'Новые бланки не будут формироваться. Все сохранённые версии останутся доступны.',
  leave: 'Если выйти без сохранения, изменения в редакторе будут потеряны.',
}
const modalTitles = {
  upload: 'Заменить файл', disable: 'Отключить генерацию?',
  save: 'Сохранить версию', leave: 'Сохранить изменения?',
}
const sourceTitles = {
  missing: 'Исходная версия удалена',
  unavailable: 'Тип вложения недоступен',
  unknown: 'Не удалось проверить версии',
}
const dialogTitle = computed(() => dialog.value === 'source' ? sourceTitles[sourceIssue.value] : modalTitles[dialog.value])
function message(e, fallback) {
  return typeof e?.message === 'string' && /[а-яё]/i.test(e.message) && !/[<>]/.test(e.message) ? e.message : fallback
}
function report(text) {
  notifications.notify({ type: 'error', bold: text })
}
async function run(action, fallback, task) {
  if (busy.value) return
  const ticket = generation
  busy.value = true
  try {
    await task()
  } catch (e) {
    if (ticket !== generation) return
    const text = message(e, fallback)
    if (action === 'load') loadError.value = text
    else if (action === 'preview') previewError.value = text
    else report(text)
  } finally {
    if (ticket === generation) busy.value = false
  }
}
function edit() {
  menu.value = false
  mobileSheet.value = false
  mode.value = 'edit'
  sample.value = null
  previewError.value = ''
}
function resetEditor(t, data, upload = null, reuse = false) {
  edit()
  dialog.value = ''
  current.value = t
  opening.value = false
  sheet.value = data
  file.value = upload
  error.value = ''
  lines.value = false
  activeCell.value = ''
  highlight.value = null
  if (!reuse) {
    const legacy = t?.items_list_start_row && t.items_list_end_row >= t.items_list_start_row
    mappings.value = (t?.mappings || []).map(m => ({ ...m }))
    form.value = {
      listStartRow: t?.list_start_row || 0,
      listEndRow: t?.list_end_row || 0,
      maxListRows: t?.max_list_rows || 0,
      itemsMaxListRows: t?.items_max_list_rows || (legacy ? t.items_list_end_row - t.items_list_start_row + 1 : 0),
    }
    separator.value = t?.concat_separator ?? ', '
  }
  baseline.value = key.value
  serial.value++
}
async function showVersion(t) {
  const ticket = generation
  const data = await getTemplateFileByID(props.uniqueAttachmentId, t.id)
  if (ticket !== generation) return
  if (!data?.byteLength) throw new Error('Не удалось открыть файл бланка')
  sourceIssue.value = ''
  resetEditor(t, data)
  opening.value = true
}
async function reload() {
  const ticket = generation
  loadError.value = ''
  await run('load', 'Не удалось загрузить версии бланка', async () => {
    const [list, groups] = await Promise.all([listTemplates(props.uniqueAttachmentId), getTemplateFields(props.uniqueAttachmentId)])
    if (ticket !== generation) return
    if (!Array.isArray(list) || !Array.isArray(groups)) throw new Error('Не удалось загрузить настройки бланка')
    templates.value = list
    fields.value = groups
    if (active.value) await showVersion(active.value)
    else if (list.length) mode.value = 'history'
  })
}
watch(() => [props.show, props.uniqueAttachmentId], () => {
  generation++
  sourceIssue.value = ''
  versionsUnknown.value = false
  busy.value = false
  previous.value = null
  resetEditor(null, null)
  templates.value = []
  replacement.value = null
  start.value = false
  if (props.show) reload()
}, { immediate: true })

function close() {
  if (busy.value || (sourceIssue.value && opening.value)) return
  if (menu.value) {
    menu.value = false
    more.value?.querySelector('button')?.focus()
    return
  }
  if (dialog.value) { dialog.value = ''; return }
  if (!finishRange()) return
  if (dirty.value) dialog.value = 'leave'
  else emit('close')
}
function toggle(value) {
  if (sourceIssue.value) return
  if (!finishRange()) return
  if (!value && activeId.value) { dialog.value = 'disable'; return }
  if (value && !templates.value.length && !ready.value) fileInput.value?.click()
  else if (value && ready.value) { dialog.value = 'save'; return }
  start.value = value
  if (value && templates.value.length && !dirty.value) mode.value = 'history'
}
function selectFile(next) {
  menu.value = false
  if (!next || busy.value || !canReplace.value || (sourceIssue.value && opening.value) || !finishRange()) return
  if (!/\.xlsx$/i.test(next.name) || !next.size) return report('Выберите непустой файл .xlsx')
  replacement.value = next
  keep.value = Boolean(sheet.value)
  if (sheet.value) dialog.value = 'upload'
  else applyFile()
}
function applyFile() {
  const next = replacement.value
  const ticket = generation
  run('upload', 'Не удалось открыть выбранный файл', async () => {
    const data = await next.arrayBuffer()
    if (ticket !== generation) return
    if (new DataView(data).getUint16(0) !== 0x504b) throw new Error('Не удалось прочитать файл Excel')
    previous.value = sheet.value ? {
      current: current.value, sheet: sheet.value, file: file.value, form: form.value,
      mappings: mappings.value, separator: separator.value, baseline: baseline.value,
    } : null
    resetEditor(null, data, next, keep.value)
    if (sourceIssue.value) opening.value = true
    start.value = true
    replacement.value = null
  })
}
function state(activate) {
  return {
    activeId: activeId.value, sourceId: current.value?.id || 0,
    localServerErrors: !!sourceIssue.value,
    file: file.value, activate, mappings: mappings.value, form: form.value, separator: separator.value,
  }
}
async function refreshVersions() {
  const ticket = generation
  dialog.value = ''
  try {
    const list = await listTemplates(props.uniqueAttachmentId, { localServerErrors: true })
    if (ticket !== generation) return
    if (!Array.isArray(list)) throw new Error()
    templates.value = list
    const opened = list.find(t => t.id === current.value?.id)
    if (opened) {
      current.value.is_active = opened.is_active
      current.value.is_draft = opened.is_draft
    }
    versionsUnknown.value = false
    return true
  } catch {
    if (ticket !== generation) return
    versionsUnknown.value = true
    if (mode.value === 'history') edit()
    throw new Error('Не удалось сверить действующую версию. Нажмите «Версии», чтобы повторить проверку.')
  }
}
// 404 может относиться и к самому типу вложения. При сверке нельзя вызывать
// reload(): он откроет действующую книгу поверх несохранённых правок.
async function checkSource() {
  const ticket = generation
  const id = props.uniqueAttachmentId
  dialog.value = ''
  edit()
  try {
    const available = await isAttachmentAvailable(id)
    if (ticket !== generation) return
    if (!available) {
      versionsUnknown.value = true
      sourceIssue.value = 'unavailable'
    } else {
      if (!await refreshVersions() || ticket !== generation) return
      if (current.value && templates.value.some(t => t.id === current.value.id)) {
        sourceIssue.value = ''
        report('Версия есть в списке. Не удалось обработать бланк. Повторите действие.')
        return
      }
      sourceIssue.value = 'missing'
    }
  } catch {
    if (ticket !== generation) return
    versionsUnknown.value = true
    sourceIssue.value = 'unknown'
  }
  if (needsSource.value) dialog.value = 'source'
}
function recover() {
  if (busy.value || !finishRange()) return
  if (canReplace.value) {
    dialog.value = ''
    fileInput.value?.click()
  } else {
    run('version', 'Не удалось проверить версии', checkSource)
  }
}
async function handleMissingSource(e, ticket) {
  if (ticket !== generation) return true
  if (e?.status !== 404 || (!current.value?.id && !sourceIssue.value)) return false
  await checkSource()
  return true
}
function save(activate) {
  if (needsSource.value || (sourceIssue.value && (activate || opening.value))) return
  if (activate && (versionsUnknown.value || dialog.value !== 'save')) return
  const ticket = generation
  const leave = dialog.value === 'leave'
  return run('save', 'Не удалось сохранить версию бланка', async () => {
    let saved
    try {
      saved = await saveTemplateVersion(props.uniqueAttachmentId, state(activate))
    } catch (e) {
      if (await handleMissingSource(e, ticket)) return
      if (ticket === generation && e?.status === 409) await refreshVersions()
      throw e
    }
    if (ticket !== generation) return
    if (activate) templates.value.forEach(t => { t.is_active = false })
    templates.value.unshift(saved)
    sourceIssue.value = ''
    resetEditor(saved, sheet.value)
    notifications.notify({ bold: activate ? 'Версия бланка включена' : 'Черновик сохранён' })
    if (leave) emit('close')
  })
}
function review(full = false) {
  if (needsSource.value || !finishRange()) return
  const ticket = generation
  mobileSheet.value = false
  menu.value = false
  mode.value = 'review'
  long.value = full
  sample.value = null
  previewError.value = ''
  run('preview', 'Не удалось проверить бланк', async () => {
    try {
      const data = await previewTemplateVersion(props.uniqueAttachmentId, state(false), full)
      if (ticket === generation) sample.value = data
    } catch (e) {
      if (!await handleMissingSource(e, ticket)) throw e
    }
  })
}
function download(data, filename) {
  saveBlobAs(new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename)
}
function downloadVersion(t) {
  run('download', 'Не удалось скачать бланк', async () => {
    download(await getTemplateFileByID(props.uniqueAttachmentId, t.id), t.original_file_name || 'Бланк.xlsx')
  })
}
function history() {
  if (!finishRange()) return
  if (!canReplace.value) return recover()
  if (versionsUnknown.value) {
    return run('version', 'Не удалось обновить версии', async () => {
      if (await refreshVersions()) history()
    })
  }
  edit()
  mode.value = 'history'
}
function changeVersion(action, t) {
  if (sourceIssue.value) {
    report('Сначала сохраните привязки с новым файлом или закройте редактор')
    return
  }
  if (versionsUnknown.value || (action === 'disable' && dialog.value !== 'disable')) return
  if (dirty.value && (action !== 'delete' || current.value?.id === t.id)) {
    report('Сначала сохраните изменения в черновике')
    return
  }
  const ticket = generation
  run('version', 'Не удалось изменить версию бланка', async () => {
    const id = props.uniqueAttachmentId
    if (action === 'open') return showVersion(t)
    if (action === 'delete' && t.is_active) return
    const result = await ({
      delete: () => deleteTemplateByID(id, t.id, activeId.value),
      activate: () => setActiveTemplate(id, t.id, activeId.value),
      disable: () => deactivateAllTemplates(id, activeId.value),
    })[action]()
    if (ticket !== generation) return
    if (result?.message) {
      await refreshVersions()
      throw new Error(result.message)
    }
    dialog.value = ''
    if (action === 'delete') {
      templates.value = templates.value.filter(v => v.id !== t.id)
      if (current.value?.id === t.id) {
        resetEditor(null, null)
        if (active.value) await showVersion(active.value)
      }
      if (templates.value.length) history()
    } else {
      templates.value.forEach(v => { v.is_active = t?.id === v.id })
      if (t) {
        t.is_draft = false
        resetEditor(null, null)
        try {
          await showVersion(t)
        } catch {
          if (ticket === generation) loadError.value = 'Версия включена. Не удалось загрузить файл, повторите загрузку.'
          return
        }
      } else {
        start.value = false
        resetEditor(null, null)
      }
    }
    notifications.notify({ bold: { activate: 'Версия включена', delete: 'Версия удалена', disable: 'Генерация отключена' }[action] })
  })
}
function copyApplied(data) {
  activeCell.value = ''
  highlight.value = null
  mappings.value = data.mappings
  separator.value = data.separator
  form.value = { ...data.form }
  serial.value++
  dialog.value = ''
  edit()
}
async function selectCell(address) {
  activeCell.value = address || ''
  if (address) {
    await nextTick()
    await viewer.value?.scrollToCell?.(address)
  }
}
function selectOnSheet(address) {
  if (busy.value || !editing.value) return
  activeCell.value = address
  panel.value?.onCellClick(address)
  if (!changingRange.value) mobileSheet.value = false
}
async function openRange() {
  edit()
  await nextTick()
  panel.value?.openRange('primary')
}
function viewerFailed(reason) {
  opening.value = false
  if (sample.value) { previewError.value = reason; return }
  const old = previous.value
  if (!old) { error.value = reason; return }
  previous.value = null
  resetEditor(old.current, old.sheet, old.file)
  form.value = old.form
  mappings.value = old.mappings
  separator.value = old.separator
  baseline.value = old.baseline
  report('Выбранный файл не удалось открыть. Прежние настройки сохранены в редакторе.')
}
</script>
<template>
  <BaseModal
    :show="show"
    width="min(1420px,95vw)"
    content-class="te-modal-rounded"
    closable
    @close="close"
  >
    <template #header>
      <div class="heading">
        <h2>Excel-бланк</h2><span
          v-if="attachmentName"
          :title="attachmentName"
        >{{ attachmentName }}</span>
      </div>
      <ToggleSwitch
        :key="activeId"
        :model-value="!!activeId"
        :disabled="busy || loading || !!loadError || versionsUnknown || !!sourceIssue"
        input-label="Генерация бланка"
        @update:model-value="toggle"
      >
        <span class="wide">Генерация бланка</span>
      </ToggleSwitch>
    </template>
    <input
      ref="fileInput"
      type="file"
      accept=".xlsx"
      hidden
      @change="selectFile($event.target.files?.[0]); $event.target.value = ''"
    >
    <div
      v-if="loadError"
      class="empty"
      role="alert"
    >
      <p>{{ loadError }}</p><button
        class="lk-button"
        @click="reload"
      >
        Повторить
      </button>
    </div>
    <LoaderSpinner
      v-else-if="loading"
      class="load-frame"
      label="Загрузка бланка…"
      aria-busy="true"
    />
    <template v-if="!loadError && (!loading || ready)">
      <div
        v-if="ready || templates.length"
        class="booktop"
      >
        <AppIcon
          name="xlsx"
          :size="21"
          class="wide"
        />
        <b :title="name">{{ ready ? name : 'Бланки' }}</b>
        <button
          class="text wide"
          :disabled="busy || !canReplace"
          @click="fileInput.click()"
        >
          {{ ready ? 'Заменить файл' : 'Выбрать файл' }}
        </button>
        <div
          v-if="ready"
          ref="more"
          class="more"
        >
          <button
            class="text dots"
            aria-label="Действия с бланком"
            :aria-expanded="menu"
            :disabled="busy"
            @click="finishRange() && (menu = !menu)"
          >
            •••
          </button>
          <div
            v-if="menu"
            class="pop"
          >
            <button @click="edit(); mode = 'all'; mobileSheet = false">
              Все привязки
            </button>
            <button @click="menu = false; dialog = 'copy'">
              Скопировать привязки
            </button>
            <button @click="openRange">
              Границы списка
            </button>
            <ToggleSwitch
              v-model="lines"
              class="wide"
            >
              Показать линии
            </ToggleSwitch>
            <button @click="download(sheet, name); menu = false">
              Скачать оригинал
            </button>
            <button
              :disabled="!canReplace"
              @click="menu = false; fileInput.click()"
            >
              Добавить версию
            </button>
          </div>
        </div>
        <div class="space" />
        <button
          v-if="templates.length || versionsUnknown"
          class="text"
          aria-label="Версии"
          :disabled="busy"
          @click="history"
        >
          <AppIcon
            name="history"
            :size="17"
          /><span class="wide">Версии</span>
        </button>
        <button
          v-if="ready && mode === 'edit'"
          class="lk-button lk-button--ghost"
          :disabled="busy || !!error || needsSource"
          @click="review(false)"
        >
          <span>Проверить<span class="wide"> бланк</span></span>
        </button>
        <button
          v-else-if="ready"
          class="lk-button lk-button--ghost"
          :disabled="busy"
          @click="edit"
        >
          К настройкам
        </button>
      </div>
      <div
        v-if="ready && mode !== 'history'"
        class="screen-switch"
      >
        <button
          :aria-pressed="mobileSheet"
          @click="mobileSheet = true"
        >
          Лист Excel
        </button>
        <button
          :aria-pressed="!mobileSheet"
          @click="mobileSheet = false"
        >
          {{ mode === 'review' ? 'Проверка' : 'Привязки' }}
        </button>
      </div>
      <div
        ref="page"
        class="pagegrid"
        :class="{ single: !ready && !templates.length, 'sheet-on': mobileSheet && mode !== 'history' }"
      >
        <section
          v-if="ready"
          class="paper"
        >
          <XlsxViewer
            :key="serial + '-' + !!sample"
            ref="viewer"
            :file-buffer="sample || sheet"
            :mappings="sample ? [] : labels"
            :cell-colors="sample ? undefined : colorMap"
            :concat-separator="separator"
            :selected-cell="editing ? activeCell : ''"
            :highlight="editing ? highlight : null"
            :read-only="!editing || busy"
            first-sheet-only
            @cell-click="selectOnSheet"
            @ready="opening = false; previous = null"
            @failed="viewerFailed"
          />
          <div
            v-if="error"
            class="fault"
            role="alert"
          >
            {{ error }}<button
              class="lk-button"
              @click="fileInput.click()"
            >
              Выбрать другой файл
            </button>
          </div>
        </section>
        <div
          v-else
          class="empty"
          @dragover.prevent
          @drop.prevent="selectFile($event.dataTransfer.files[0])"
        >
          <AppIcon
            name="xlsx"
            :size="44"
          />
          <h3>{{ start || templates.length ? 'Добавьте бланк Excel' : 'Генерация бланка выключена' }}</h3>
          <p>Выберите файл .xlsx или перетащите его сюда. Генерация начнётся после включения версии.</p>
          <button
            class="lk-button lk-button--primary"
            :disabled="busy"
            @click="fileInput.click()"
          >
            Выбрать файл
          </button>
        </div>
        <TemplateBindingsPanel
          v-if="ready"
          v-show="editing"
          :key="serial"
          ref="panel"
          v-model="mappings"
          v-model:form="form"
          v-model:separator="separator"
          :inert="busy || !!error"
          :active-cell="activeCell"
          :field-groups="fields"
          :attachment-type="attachmentType"
          :mode="mode === 'all' ? 'all' : 'edit'"
          @mode="mode = $event"
          @select="selectCell"
          @highlight="highlight = $event"
        />
        <TemplateVersionsPanel
          v-if="mode === 'history'"
          :templates="templates"
          :enabled="!!activeId"
          :current-id="current?.id"
          :busy="busy"
          @open="changeVersion('open', $event)"
          @activate="changeVersion('activate', $event)"
          @delete="changeVersion('delete', $event)"
          @download="downloadVersion"
        />
        <TemplateReviewPanel
          v-if="mode === 'review'"
          :result="sample ? sampleCounts : null"
          :loading="busy"
          :error="previewError"
          :long="long"
          :mappings="mappings"
          :field-groups="fields"
          :attachment-type="attachmentType"
          :form="form"
          @sample="review"
          @edit="edit"
          @download="download(sample, 'Пример — ' + name)"
        />
        <TemplateLinkLines
          v-if="lines && editing && ready"
          @select="selectOnSheet"
        />
      </div>
    </template>
    <template
      v-if="!loading && !loadError"
      #actions
    >
      <div class="bar">
        <span
          class="status"
          :title="status"
        ><span class="wide">{{ status }}</span><span class="compact">{{ compactStatus }}</span></span>
        <button
          class="lk-button lk-button--ghost"
          :disabled="busy"
          @click="close"
        >
          {{ dirty ? 'Отмена' : 'Закрыть' }}
        </button>
        <button
          v-if="needsSource"
          class="lk-button lk-button--primary"
          :disabled="busy"
          @click="recover"
        >
          {{ canReplace ? 'Заменить' : 'Повторить' }}
        </button>
        <button
          v-else-if="ready"
          class="lk-button lk-button--primary"
          :disabled="busy || !!error"
          @click="finishRange() && (dialog = 'save')"
        >
          <span>Сохранить<span class="wide"> версию</span></span>
        </button>
        <button
          v-else-if="templates.length"
          class="lk-button lk-button--primary"
          :disabled="busy"
          @click="fileInput.click()"
        >
          Выбрать файл
        </button>
      </div>
    </template>
  </BaseModal>
  <TemplateCopyDialog
    v-if="dialog === 'copy'"
    :unique-attachment-id="uniqueAttachmentId"
    :current-id="current?.id"
    :attachment-type="attachmentType"
    :mappings="mappings"
    :field-groups="fields"
    :form="form"
    :separator="separator"
    @close="dialog = ''"
    @apply="copyApplied"
  />
  <BaseModal
    v-if="dialogTitle"
    :show="true"
    width="min(565px,92vw)"
    :z-index="1010"
    :title="dialogTitle"
    :closable="!busy"
    @close="close"
  >
    <div class="details">
      <template v-if="dialog === 'source'">
        <p>Привязки и границы списков остались в этой вкладке.</p>
        <p v-if="canReplace">
          Выберите файл Excel, чтобы перенести правки в новый черновик. Действующий бланк не изменится.
        </p>
        <p v-else>
          Оставьте вкладку открытой и повторите проверку, когда вложение станет доступно.
        </p>
      </template>
      <template v-else-if="dialog === 'upload'">
        <p>Файл откроется в редакторе. Сохранённые версии останутся без изменений.</p>
        <b>{{ replacement?.name }}</b>
        <p v-if="sourceIssue">
          Перенесём текущие привязки и границы. Перед сохранением черновика проверьте ячейки.
        </p>
        <ToggleSwitch
          v-else
          v-model="keep"
        >
          Взять текущие привязки и границы
        </ToggleSwitch>
      </template>
      <p v-else-if="modalNotes[dialog]">
        {{ modalNotes[dialog] }}
      </p>
      <template v-else>
        <p>Файл, границы списков и привязки сохранятся вместе. Черновик можно открыть в разделе «Версии».</p>
        <b>{{ name }}</b>
        <p>Привязок — {{ mappings.length }}<span v-if="form.maxListRows"> · Строки {{ form.listStartRow }}–{{ form.listEndRow }}</span></p>
        <p
          v-if="previewError"
          role="alert"
        >
          {{ previewError }}
        </p>
      </template>
    </div>
    <template #actions>
      <div class="bar confirm">
        <button
          v-if="dialog === 'leave'"
          class="text danger"
          :disabled="busy"
          @click="emit('close')"
        >
          Выйти без сохранения
        </button>
        <div class="space" />
        <button
          v-if="dialog === 'save'"
          class="lk-button lk-button--ghost"
          :disabled="busy"
          @click="save(false)"
        >
          Оставить черновиком
        </button>
        <button
          v-else
          class="lk-button lk-button--ghost"
          :disabled="busy"
          @click="dialog = ''"
        >
          {{ dialog === 'leave' || dialog === 'source' ? 'Остаться' : 'Отмена' }}
        </button>
        <button
          v-if="dialog === 'source'"
          class="lk-button lk-button--primary"
          :disabled="busy"
          @click="recover"
        >
          {{ canReplace ? 'Выбрать файл' : 'Повторить проверку' }}
        </button>
        <button
          v-else-if="dialog === 'upload'"
          class="lk-button lk-button--primary"
          :disabled="busy"
          @click="applyFile"
        >
          Открыть в редакторе
        </button>
        <button
          v-else-if="dialog === 'disable'"
          class="lk-button lk-button--primary"
          :disabled="busy"
          @click="changeVersion('disable')"
        >
          Отключить
        </button>
        <button
          v-else-if="dialog === 'leave' && !needsSource"
          class="lk-button lk-button--primary"
          :disabled="busy || !!error"
          @click="save(false)"
        >
          В черновик
        </button>
        <button
          v-else-if="dialog === 'save' && !sourceIssue"
          class="lk-button lk-button--primary"
          :disabled="busy || !!previewError || versionsUnknown"
          @click="save(true)"
        >
          Сохранить и включить
        </button>
      </div>
    </template>
  </BaseModal>
</template>
<style scoped>
:global(.te-modal-rounded .base-modal__body) { padding:0; }
:global(.te-modal-rounded .base-modal__header) { gap:20px; padding:16px 24px; }
:global(.te-modal-rounded .base-modal__actions) { padding:14px 24px; }
.heading,.bar,.booktop,.text { display:flex; align-items:center; gap:14px; min-width:0; }
.heading,.space,.status { flex:1; }
.heading h2 { font-size:20px; margin:0; white-space:nowrap; }
.heading span { padding-left:16px; border-left:1px solid var(--border); }
.heading span,.status,.booktop b { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.heading span,.status,.empty p,.details p { color:var(--text-muted); }
.bar { width:100%; font-size:13px; }
button { white-space:nowrap; cursor:pointer; font:inherit; }
button:disabled { opacity:.5; cursor:default; }
.lk-button { padding:9px 16px; font-size:13px; font-weight:600; min-height:36px; border-radius:999px; }
.text,.pop button,.screen-switch button { background:none; border:0; color:var(--accent-text); font-size:14px; font-weight:550; gap:8px; padding:0; }
.text:hover { text-decoration:underline; }
.danger { color:var(--danger-text); }
.booktop { padding:12px 24px; gap:18px; border-bottom:1px solid var(--border); font-size:14px; position:relative; z-index:5; }
.booktop b { min-width:0; font-weight:550; }
.booktop > svg,.empty svg { color:var(--success-text); flex:none; }
.booktop button,.more { flex:none; }
.more { position:relative; }
.dots { padding:7px; letter-spacing:2px; }
.pop { position:absolute; top:100%; left:0; padding:8px; background:var(--surface); border:1px solid var(--border); border-radius:18px; box-shadow:0 12px 36px #16193021; display:grid; }
.pop button,.pop .toggle-switch { text-align:left; color:var(--text); padding:11px 14px; border-radius:11px; }
.pop button:hover { background:var(--accent-tint); }
@media (max-width: 767.98px) and (max-height: 460px) {
  /* Высота окна без шапки с ручкой, строки книги и нижней панели. */
  .pop { padding-block: 3px; max-height: calc(90dvh - 190px); overflow-y: auto; }
  .pop button { min-height: 36px; padding-block: 8px; }
}
.pagegrid { display:grid; position:relative; grid-template-columns:minmax(0,1fr) min(405px,43vw); grid-template-rows:minmax(0,1fr); height:clamp(280px,calc(90dvh - 211px),690px); }
.pagegrid.single { grid-template-columns:1fr; }
.pagegrid > :is(aside,section:not(.paper)) { min-height:0; min-width:0; border-left:1px solid var(--border); overflow:auto; }
.paper { position:relative; min-width:0; min-height:0; padding:16px; background:var(--surface-sunken); }
.paper :deep(.xlsx-viewer) { height:100%; border:1px solid var(--border); border-radius:14px; overflow:hidden; }
.empty,.fault { display:flex; flex-direction:column; gap:18px; align-items:center; justify-content:center; text-align:center; }
.empty { padding:24px; }
.load-frame { height:clamp(280px,calc(90dvh - 85px),832px); }
/* Keep the workbook mounted while its first sheet is parsed. */
.load-frame ~ :is(.booktop,.screen-switch,.pagegrid) { position:absolute; visibility:hidden; inset-inline:0; top:0; }
.empty h3,.empty p,.details p { margin:0; line-height:1.55; max-width:42ch; }
.details { display:grid; gap:16px; padding:22px 26px; overflow-wrap:anywhere; }
.fault { position:absolute; inset:0; background:var(--surface); padding:20px; }
.screen-switch,.compact { display:none; }
@media(max-width:850px) {
  :global(.te-modal-rounded .base-modal__header), :global(.te-modal-rounded .base-modal__actions) { padding:12px; gap:10px; }
  .wide,.heading span { display:none; } .compact { display:inline; }
  .heading h2 { font-size:16px; }
  .heading span { font-size:12px; padding-left:8px; }
  .heading,.bar,.booktop { gap:8px; }
  .booktop { padding:8px 12px; }
  .more { position:static; }
  .pop { left:12px; }
  .lk-button { padding:8px 12px; font-size:12px; }
  .screen-switch { display:flex; padding:6px; gap:8px; border-bottom:1px solid var(--border); }
  .screen-switch button { flex:1; padding:8px; border-radius:24px; }
  .screen-switch button[aria-pressed=true] { background:var(--accent-tint); }
  .pagegrid { grid-template-columns:minmax(0,1fr); height:clamp(280px,calc(97dvh - 248px),690px); }
  .pagegrid:not(.sheet-on) > .paper,.sheet-on > :not(.paper),.pagegrid:has(.versions) .empty { display:none; }
  .paper { padding:6px; }
  .status { font-size:12px; }
}
@media (max-width: 767.98px) {
  :global(.te-modal-rounded > .base-modal__body:has(> .screen-switch):not(:has(> .load-frame))) {
    display: flex;
    flex-direction: column;
  }
  .booktop, .screen-switch { flex: none; }
  .screen-switch + .pagegrid { min-height: 132px; flex: 1 1 auto; }
}
@media (max-width: 767.98px) and (max-height: 409.98px) {
  /* На коротком экране прокручиваем панели над списком, сохраняя нижние кнопки. */
  :global(.te-modal-rounded:has(.base-dropdown[data-dropdown-open="true"])) { height: 90dvh; }
  :global(.te-modal-rounded > .base-modal__body:has(.base-dropdown[data-dropdown-open="true"])) {
    scroll-snap-type: y mandatory;
  }
  .screen-switch + .pagegrid:has(.base-dropdown[data-dropdown-open="true"]) {
    min-height: 100%;
    scroll-snap-align: end;
  }
}
@media(max-width:570px) {
  .confirm { display:grid; grid-template-columns:1fr; }
  .confirm .space { display:none; }
  .confirm .text { justify-content:center; padding:5px; }
  .bar:not(.confirm) { justify-content:space-between; }
  .status { max-width:35vw; }
}
</style>
