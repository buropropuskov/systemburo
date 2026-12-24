export const columns = {
  people: { key: 'employee', label: 'Сотрудники', title: 'Список сотрудников', single: 'Сотрудник' },
  cars: { key: 'car', label: 'Автомобили', title: 'Список автомобилей', single: 'Автомобиль' },
  items: { key: 'item', label: 'ТМЦ', title: 'Оборудование и материалы', single: 'Позиция' },
}

export const address = value => String(value || '').trim().toUpperCase()
export const col = cell => /^[A-Z]+/.exec(address(cell))?.[0] || ''
export const row = cell => Number(/^[A-Z]+(\d+)$/.exec(address(cell))?.[1] || 0)
export const includesRow = (range, number) => range && range.start <= number && range.end >= number
export const validRow = n => Number.isInteger(n) && n > 0 && n <= 10000
export const validCell = cell => validRow(row(cell)) && /^[A-Z]{1,2}$/.test(col(cell)) &&
  (col(cell).length === 1 || col(cell) <= 'IV')
export const countRows = range => range.end - range.start + 1
export const isItem = m => m.field_path.startsWith('item.')

export function itemStart(mappings) {
  const starts = mappings.filter(isItem).map(m => row(m.cell_ref)).filter(validRow)
  return starts.length ? Math.min(...starts) : 0
}

export function groupFor(mapping, primary, ranges) {
  const prefix = mapping.field_path.split('.')[0]
  if (['employee', 'car', 'item'].includes(prefix)) {
    return prefix === primary || prefix === 'item' ? prefix : 'legacy'
  }
  if (mapping.is_list_field) return 'legacy'
  return groupAt(mapping.cell_ref, ranges)
}

export function groupAt(cell, ranges) {
  return Object.keys(ranges).find(key => includesRow(ranges[key], row(cell))) || 'app'
}

// The server derives the second table's position from its first item.* mapping.
// Rebase the list anchors and its repeated application fields as a single edit.
export function rebaseRange(entries, key, range, other) {
  if (!validRow(range.start) || !validRow(range.end) || range.start > range.end) {
    return { error: 'Укажите первую и последнюю строки по порядку, от 1 до 10 000.' }
  }
  if (other && range.start <= other.end && range.end >= other.start) {
    return { error: 'Строки двух списков не должны пересекаться.' }
  }
  const occupied = new Set(entries.filter(e => e.key !== key && includesRow(range, row(e.cell))).map(e => col(e.cell)))
  const sources = new Map()
  const mappings = []
  for (const entry of entries) {
    const { mapping, cell } = entry
    if (entry.key !== key) {
      mappings.push(mapping)
      continue
    }
    const target = col(cell) + range.start
    if (!validCell(target) || occupied.has(col(cell)) || (sources.has(target) && sources.get(target) !== cell)) {
      return { error: 'Проверьте привязки в столбце ' + col(cell) + '. Новая граница объединит разные ячейки.' }
    }
    sources.set(target, cell)
    mappings.push(target === cell ? mapping : { ...mapping, cell_ref: target })
  }
  return { mappings }
}

export function fieldsFor(groups, key, common, query, refs) {
  const search = query.trim().toLocaleLowerCase('ru')
  return groups.map(group => ({
    ...group,
    fields: (group.fields || []).filter(field => {
      if (common ? field.is_list : !field.is_list || !field.path.startsWith(key + '.')) return false
      const aliases = group.group === 'app_cars' ? 'автомобили машины транспорт тс' : ''
      return [field.label, field.path, group.label, aliases, ...refs(field.path)].some(value =>
        String(value || '').toLocaleLowerCase('ru').includes(search))
    }),
  })).filter(group => group.fields.length)
}
