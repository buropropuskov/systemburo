import { captureEmployee, restoreEmployee } from './employeeEntryState'
import { captureVehicle, restoreVehicle } from './vehicleEntryState'
import { captureItem, restoreItem } from './itemEntryState'

const editors = {
  people: { ref: 'employeeForm', reset: 'clearEmployeeForm', capture: captureEmployee, restore: restoreEmployee },
  cars: { ref: 'vehicleForm', reset: 'clearVehicleForm', capture: captureVehicle, restore: restoreVehicle },
  items: { ref: 'itemsForm', reset: 'clearForm', capture: captureItem, restore: restoreItem },
}

// Состояние относится к одной открытой форме и не входит в данные заявки.
const forms = new WeakMap()

// Сравнение не зависит от того, какой список открыт. Автовыбор справочника
// и порядок нажатий на одни и те же места не считаем правкой.
function selection(editor) {
  const options = editor.availableCitizenships ?? editor.availableFormats?.map(item => item.format) ?? []
  const initial = options.find(item => item.is_default) ?? options[0]
  const id = editor.selectedCitizenship?.id ?? editor.pendingCitizenshipId ?? editor.selectedFormat?.format?.id
  const choice = id === initial?.id ? null : id ?? null
  const tables = editor.selectedPassageTables ?? []
  return choice == null && !tables.length ? null : [choice, [...tables].sort((a, b) => a - b)]
}

export function editorSelections(form) {
  const result = Object.create(null)
  for (const [key, draft] of forms.get(form) ?? []) {
    if (draft.selection) result[key] = draft.selection
  }
  const editor = form.$refs.employeeForm ?? form.$refs.vehicleForm
  if (editor && form.selectedAttachment) {
    const current = selection(editor)
    if (current) result[form.attachmentKey(form.selectedAttachment)] = current
  }
  return result
}

export function hasParkedInput(form) {
  const state = forms.get(form)
  if (!state) return false
  for (const draft of state.values()) {
    if (draft.pending !== false) return true
  }
  return false
}

// Проверяем до первой отправки, но после сверки уже начатой команды.
export function unfinishedEntry(form) {
  const saved = forms.get(form)
  const { employeeForm, vehicleForm, itemsForm } = form.$refs
  const editing = employeeForm?.editingEmployee || vehicleForm?.editingVehicle || itemsForm?.editingItem
  const activeKey = editing && form.attachmentKey(form.selectedAttachment)
  const index = form.attachments.findIndex(item => {
    const key = form.attachmentKey(item)
    if (editing) return key === activeKey
    const draft = saved?.get(key)
    return draft && draft.pending !== false
  })
  if (index < 0 && !editing) return null
  const attachment = form.attachments[index] ?? form.selectedAttachment
  const name = attachment?.display_name || attachment?.attachment_display_name || attachment?.attachment_name
  const label = name ? 'Во вложении «' + name + '»' : index < 0 ? 'В текущем вложении' : 'Во вложении №' + (index + 1)
  const isEdit = editing || saved?.get(form.attachmentKey(attachment))?.id != null
  return isEdit ? label + ' примените или отмените правку строки.' : label + ' добавьте запись или очистите поля.'
}

export function forgetEntry(form, key) {
  forms.get(form)?.delete(key)
}

export function clearEntries(form) {
  forms.delete(form)
}

function findRow(form, attachment, key, id) {
  if (id == null) return null
  return form.rowsForAttachment(attachment.attachment_type, key)
    .find(row => row.id === id && !row.isPending)
}

async function changeEditor(next, previous) {
  if (this.formClosed) return
  const oldKey = this.attachmentKey(previous)
  const key = this.attachmentKey(next)
  if (oldKey === key && previous?.attachment_type === next?.attachment_type) return
  const saved = forms.get(this) ?? new Map()
  forms.set(this, saved)
  const source = editors[previous?.attachment_type]
  const editor = source && this.$refs[source.ref]
  if (editor?.[source.reset] && this.attachments.some(a => this.attachmentKey(a) === oldKey && a.attachment_type === previous.attachment_type)) {
    const draft = source.capture(editor)
    if (draft?.pending === false) draft.selection = selection(editor)
    if (draft && (draft.id == null || findRow(this, previous, oldKey, draft.id))) saved.set(oldKey, draft)
    else saved.delete(oldKey)
  }
  if (previous) {
    this.byFactPending = false
    this.placeNotices = []
  }
  const target = editors[next?.attachment_type]
  if (!target) return

  // До перерисовки у дочернего компонента ещё прежние строки и настройки.
  await this.$nextTick()
  if (this.formClosed || this.selectedAttachment !== next || forms.get(this) !== saved) return
  const active = this.$refs[target.ref]
  if (!active?.[target.reset]) return
  const draft = saved.get(key)
  const row = draft && findRow(this, next, key, draft.id)
  if (active === editor || draft) {
    const valid = draft && (draft.id == null || row)
    target.restore(active, valid ? draft : null, row ?? null)
  }
  saved.delete(key)
}

export default {
  computed: {
    vehicleUnloadSelection() {
      return { applicationUnloadPlaces: this.applicationUnloadPlaces, unloadPlacesCleared: this.unloadPlacesCleared }
    },
  },
  watch: {
    selectedAttachment: changeEditor,
    formClosed: { flush: 'sync', handler(closed) { if (closed) clearEntries(this) } },
  },
  beforeUnmount() { clearEntries(this) },
}
