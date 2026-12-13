import { computed, ref, watch, onBeforeUnmount } from 'vue'
import {
  address, col, columns, countRows, fieldsFor, groupAt, groupFor,
  itemStart, rebaseRange, row, validCell, validRow,
} from './templateBindingRows'

export function useTemplateBindings(props, emit) {
  const section = ref('app')
  const view = ref('list')
  const cell = ref('')
  const search = ref('')
  const common = ref(false)
  const error = ref('')
  const editing = ref(null)
  const pending = ref(null)
  const target = ref('')
  const removing = ref(null)
  const pendingItems = ref(null)
  const draft = ref(null)
  const pickingEnd = ref(false)

  const primary = computed(() => columns[props.attachmentType] || columns.people)
  const tabs = computed(() => [
    { key: 'app', label: 'Заявка', title: 'Поля заявки' }, primary.value,
    ...(primary.value.key === 'item' ? [] : [columns.items]),
  ])
  const tab = computed(() => tabs.value.find(t => t.key === section.value) || tabs.value[0])
  const isList = computed(() => section.value !== 'app')
  const secondary = computed(() => section.value === 'item' && primary.value.key !== 'item')
  const startItems = computed(() => itemStart(props.modelValue))
  const ranges = computed(() => {
    const { listStartRow, listEndRow, itemsMaxListRows } = props.form
    const result = {}
    if (listStartRow && listEndRow) result[primary.value.key] = { start: Number(listStartRow), end: Number(listEndRow) }
    if (primary.value.key !== 'item') {
      if (startItems.value) {
        result.item = { start: startItems.value, end: startItems.value + Math.max(1, itemsMaxListRows || 0) - 1 }
      } else if (pendingItems.value) result.item = pendingItems.value
    }
    return result
  })
  const range = computed(() => ranges.value[section.value])
  const labels = computed(() => new Map(props.fieldGroups.flatMap(g =>
    (g.fields || []).map(field => [field.path, field.label]))))
  const label = path => labels.value.get(path) || 'Недоступное поле'
  const entries = computed(() => props.modelValue.map((mapping, index) => ({
    mapping, index, key: groupFor(mapping, primary.value.key, ranges.value),
    cell: address(mapping.cell_ref), title: label(mapping.field_path),
  })))
  const refs = path => entries.value.filter(e => e.mapping.field_path === path).map(e => e.cell)
  const at = dest => entries.value.filter(e => e.cell === dest)
  const current = computed(() => at(cell.value))
  const rows = computed(() => {
    const grouped = new Map()
    for (const entry of entries.value) {
      if (entry.key !== section.value) continue
      if (!grouped.has(entry.cell)) grouped.set(entry.cell, [])
      grouped.get(entry.cell).push(entry.title)
    }
    return Array.from(grouped, ([ref, names]) => ({
      ref, title: names.length === 1 ? names[0] : names[0] + ' +' + (names.length - 1),
    })).sort((a, b) => row(a.ref) - row(b.ref) || col(a.ref).length - col(b.ref).length || col(a.ref).localeCompare(col(b.ref)))
  })
  const allGroups = computed(() => {
    const term = search.value.trim().toLowerCase()
    return [...tabs.value, { key: 'legacy', label: 'Поля другого типа вложения' }].map(group => ({
      ...group,
      rows: entries.value.filter(e => e.key === group.key &&
        [e.cell, e.title, e.mapping.field_path].some(t => t.toLowerCase().includes(term))),
    })).filter(group => group.rows.length)
  })
  const fields = computed(() => fieldsFor(props.fieldGroups, section.value,
    !isList.value || common.value, search.value, refs))
  const occupied = computed(() => at(target.value))
  const duplicate = computed(() => occupied.value.some(e => e.mapping.field_path === pending.value?.field_path))
  const mayMerge = computed(() => !pending.value?.is_list_field && !occupied.value.some(e => e.mapping.is_list_field))

  // A copied version replaces mappings in place. Never apply a pending index
  // from the previous draft to an unrelated field.
  watch(() => props.modelValue, () => {
    if (editing.value || removing.value || pending.value ||
      (view.value === 'card' && !current.value.length)) showList()
  })

  function clear() {
    search.value = ''
    error.value = ''
    pending.value = null
    target.value = ''
    editing.value = null
    removing.value = null
    draft.value = null
    pickingEnd.value = false
    common.value = false
    if (view.value === 'range') emit('highlight', null)
  }
  function showList(key = section.value) {
    clear()
    section.value = key
    view.value = 'list'
    cell.value = ''
  }
  function reset() {
    pendingItems.value = null
    showList('app')
  }
  watch(() => props.attachmentType, reset)
  watch(() => props.mode, mode => { if (mode === 'all') showList() })
  onBeforeUnmount(() => { if (view.value === 'range') emit('highlight', null) })

  function selectTab(key) {
    showList(key)
    const first = rows.value[0]?.ref || (range.value?.start && 'A' + range.value.start)
    if (first) emit('select', first)
  }
  function openCell(ref, key) {
    clear()
    cell.value = ref
    section.value = key === 'legacy' ? 'app' : key
    view.value = at(ref).length ? 'card' : 'pick'
    if (props.mode !== 'edit') emit('mode', 'edit')
    emit('select', ref)
  }
  function pick(entry = null, fieldFirst = false) {
    clear()
    if (fieldFirst) {
      if (isList.value && !range.value) return openRange(secondary.value ? 'items' : 'primary')
      cell.value = ''
    }
    editing.value = entry
    common.value = Boolean(entry && !entry.mapping.is_list_field)
    view.value = 'pick'
  }

  function publish(next) {
    if (primary.value.key !== 'item') {
      const after = itemStart(next)
      if (!after && startItems.value) {
        pendingItems.value = ranges.value.item
        emit('update:form', { ...props.form, itemsMaxListRows: 0 })
      } else if (after && !startItems.value && pendingItems.value) {
        emit('update:form', { ...props.form, itemsMaxListRows: countRows(pendingItems.value) })
        pendingItems.value = null
      }
    }
    emit('update:modelValue', next)
  }
  function choose(field) {
    error.value = ''
    const mapping = { field_path: field.path, is_list_field: Boolean(field.is_list), cell_ref: cell.value }
    if (!cell.value) {
      pending.value = mapping
      view.value = 'place'
      return
    }
    const index = editing.value?.index
    if (current.value.some(e => e.index !== index && (field.is_list || e.mapping.is_list_field))) {
      error.value = 'Полю списка нужен отдельный столбец.'
      return
    }
    if (current.value.some(e => e.index !== index && e.mapping.field_path === field.path)) {
      error.value = 'Это поле уже привязано к этой ячейке.'
      return
    }
    const next = [...props.modelValue]
    if (index == null) next.push(mapping)
    else next[index] = { ...next[index], ...mapping }
    publish(next)
    clear()
    view.value = 'card'
  }
  function beginMove(entry) {
    clear()
    editing.value = entry
    pending.value = entry.mapping
    view.value = 'place'
  }
  function place(replace) {
    if (occupied.value.length && !replace && (!mayMerge.value || duplicate.value)) return
    const next = props.modelValue.filter((m, index) => index !== editing.value?.index &&
      !(replace && address(m.cell_ref) === target.value))
    next.push({ ...pending.value, cell_ref: target.value })
    publish(next)
    cell.value = target.value
    section.value = groupAt(cell.value, ranges.value)
    clear()
    view.value = 'card'
    emit('select', cell.value)
  }
  function onCellClick(value) {
    const ref = address(value)
    const number = row(ref)
    if (removing.value) return
    if (!validCell(ref)) {
      error.value = 'Выберите ячейку от A1 до IV10000.'
      return
    }
    error.value = ''
    if (view.value === 'range') {
      if (pickingEnd.value) {
        const first = draft.value.start
        draft.value.start = Math.min(number, first)
        draft.value.end = Math.max(number, first)
      } else {
        draft.value.start = number
        draft.value.end = number
      }
      pickingEnd.value = !pickingEnd.value
      return
    }
    const key = groupAt(ref, ranges.value)
    const anchor = key === 'app' ? ref : col(ref) + ranges.value[key].start
    const columnEntry = key === 'app' ? null : entries.value.find(e =>
      e.key === key && col(e.cell) === col(ref))
    if (pending.value) {
      target.value = ''
      if (key === 'item' && primary.value.key !== 'item' && !startItems.value && !pending.value.is_list_field) {
        error.value = 'Сначала добавьте хотя бы один столбец ТМЦ.'
        return
      }
      if (pending.value.is_list_field && !pending.value.field_path.startsWith(key + '.')) {
        error.value = 'Выберите столбец в границах нужного списка.'
        return
      }
      if (!editing.value && isList.value && section.value !== key) {
        error.value = 'Выберите ячейку в границах этого списка.'
        return
      }
      const destination = columnEntry?.cell || anchor
      if (editing.value?.cell === destination) return
      target.value = destination
      if (!occupied.value.length) place(false)
      return
    }
    const existing = at(ref)[0] || columnEntry
    openCell(existing?.cell || anchor, existing?.key || key)
  }
  function reorder(position, delta) {
    const first = current.value[position].index
    const second = current.value[position + delta].index
    const next = [...props.modelValue]
    next[first] = props.modelValue[second]
    next[second] = props.modelValue[first]
    emit('update:modelValue', next)
  }
  function remove(all) {
    const entry = removing.value
    const next = props.modelValue.filter((m, index) => all
      ? m.field_path !== entry.mapping.field_path : index !== entry.index)
    publish(next)
    removing.value = null
    if (!next.some(m => address(m.cell_ref) === cell.value)) showList()
  }

  function openRange(which = 'primary') {
    showList(which === 'items' ? 'item' : primary.value.key)
    if (props.mode !== 'edit') emit('mode', 'edit')
    const { start = '', end = '' } = range.value || {}
    const limit = Number(props.form.maxListRows || 0)
    draft.value = { start, end, limit, custom: !secondary.value && limit > 0 && limit !== end - start + 1 }
    view.value = 'range'
    if (start) emit('select', 'A' + start)
  }
  watch(draft, value => {
    if (!value) return
    error.value = ''
    const { start, end } = value
    emit('highlight', validRow(start) && validRow(end) && end >= start ? { start, end } : null)
  }, { deep: true })
  function applyRange() {
    const { start, end, limit, custom } = draft.value
    const next = { start, end }
    const other = secondary.value ? ranges.value[primary.value.key] : primary.value.key === 'item' ? null : ranges.value.item
    const result = rebaseRange(entries.value, section.value, next, other)
    if (result.error) {
      error.value = result.error
      return
    }
    if (custom && (!validRow(limit) || limit > countRows(next))) {
      error.value = 'Число строк до расширения должно быть от 1 до ' + countRows(next) + '.'
      return
    }
    if (secondary.value && !startItems.value) {
      pendingItems.value = next
    } else {
      const params = secondary.value ? { itemsMaxListRows: countRows(next) }
        : { listStartRow: start, listEndRow: end, maxListRows: custom ? limit : countRows(next) }
      if (result.mappings.some((m, i) => props.modelValue[i] !== m)) emit('update:modelValue', result.mappings)
      emit('update:form', { ...props.form, ...params })
    }
    showList()
    emit('select', 'A' + start)
  }
  return {
    section, tab, tabs, view, cell, search, common, error, editing, pending, target, removing,
    primary, isList, secondary, range, startItems, entries, rows, current, fields, allGroups,
    label, refs, occupied, duplicate, mayMerge, draft, pickingEnd, reset, selectTab, showList, openCell,
    pick, choose, beginMove, place, onCellClick, reorder, remove, openRange, applyRange,
  }
}
