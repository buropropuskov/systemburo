import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import TemplateBindingsPanel from '../TemplateBindingsPanel.vue'
import { validCell } from '../templateBindingRows'

const field = (path, label, is_list = false) => ({ path, label, is_list })
const map = (cell_ref, field_path, is_list_field = false) => ({ cell_ref, field_path, is_list_field })
const groups = [
  { group: 'application', label: 'Заявка', fields: [
    field('application.organization', 'Организация'), field('application.company', 'Компания'),
  ] },
  { group: 'custom', label: 'Дополнительные поля', fields: [field('custom.1', 'Место проведения работ')] },
  { group: 'employee', label: 'Сотрудник', fields: [
    field('employee.last_name', 'Фамилия', true), field('employee.first_name', 'Имя', true),
  ] },
  { group: 'car', label: 'Автомобиль', fields: [field('car.mark_name', 'Марка', true)] },
  { group: 'item', label: 'ТМЦ', fields: [field('item.name', 'Наименование', true)] },
]
function setup(modelValue = [], extra = {}) {
  const panel = mount(TemplateBindingsPanel, {
    props: {
      modelValue, fieldGroups: groups, mode: 'edit', attachmentType: 'people', separator: ', ',
      form: { listStartRow: 24, listEndRow: 38, maxListRows: 15, itemsMaxListRows: 0 },
      'onUpdate:modelValue': value => panel.setProps({ modelValue: value }),
      'onUpdate:form': form => panel.setProps({ form }),
      'onUpdate:separator': separator => panel.setProps({ separator }),
      onMode: mode => panel.setProps({ mode }),
      ...extra,
    },
    global: {
      stubs: {
        AppIcon: true,
        BaseModal: { props: ['show'], template: '<div v-if="show"><slot /><slot name="actions" /></div>' },
        BaseDropdown: { props: ['modelValue', 'options'], template: '<button @click="$emit(\'update:modelValue\', \'newline\')">Перенос строки</button>' },
      },
    },
  })
  async function select(cell) {
    panel.vm.onCellClick(cell)
    await nextTick()
  }
  async function click(text) {
    const button = panel.findAll('button').findLast(b => b.text() === text)
    expect(button, text).toBeDefined()
    await button.trigger('click')
  }
  return { panel, click, select, mappings: () => panel.props('modelValue') }
}

describe('Панель привязок бланка', () => {
  it('выбирает транспорт заявки как значение одной ячейки, сохраняет фильтр при поиске', async () => {
    const cars = { group: 'app_cars', label: 'Транспорт заявки', fields: [
      field('app_cars.numbers', 'Номера ТС'), field('app_cars.count', 'Число машин'),
    ] }
    const { click, select, panel, mappings } = setup([], { fieldGroups: [...groups, cars] })
    await select('A12')
    const search = panel.get('input[type="search"]')
    await search.setValue('АВТО')
    expect(panel.findAll('.option')).toHaveLength(2)
    await click('Автомобили')
    expect(panel.text()).toContain('в одну ячейку')
    await search.setValue('организация')
    expect(panel.text()).toContain('Подходящих полей нет')
    await click('Все поля')
    expect(panel.findAll('.option')).toHaveLength(1)
    await search.setValue('')
    await click('Автомобили')
    await click('Номера ТС')
    expect(mappings()).toEqual([map('A12', 'app_cars.numbers')])
  })

  it('разделяет название и возврат, возвращает из выбора в карточку и затем к списку', async () => {
    const { click, panel } = setup([map('A12', 'application.organization')])
    const row = panel.get('button.bind')
    expect(row.find('svg').exists()).toBe(false)
    await row.trigger('click')
    expect(panel.get('.section-top span').text()).toBe('Заявка')
    await click('Изменить')
    expect(panel.find('[aria-label="Источник данных"]').exists()).toBe(false)
    await click('Назад')
    expect(panel.text()).toContain('Пример заполнения')
    await click('Назад')
    expect(panel.find('button.bind').exists()).toBe(true)
  })

  it('поддерживает оба порядка выбора и сохраняет незнакомые старые поля', async () => {
    const old = { ...map('D19', 'custom.999'), id: 33 }
    const { click, select, panel, mappings } = setup([old])
    await click('Добавить')
    await click('Место проведения работ')
    await select('B7')
    await select('E16')
    await panel.get('input[type="search"]').setValue('ОРГ')
    expect(panel.findAll('.option')).toHaveLength(1)
    await click('Организация')
    expect(mappings()).toEqual([old, map('B7', 'custom.1'), map('E16', 'application.organization')])
    expect(panel.get('[data-bind-ref="E16"]').exists()).toBe(true)
  })

  it('не меняет занятую ячейку до выбора и сохраняет порядок других привязок', async () => {
    const org = map('E16', 'application.organization')
    const company = map('A20', 'application.company')
    const other = map('B7', 'custom.1')
    const { click, select, mappings, panel } = setup([org, company, other])
    await select('E16')
    await click('Перенести')
    await select('A20')
    expect(panel.emitted('update:modelValue')).toBeUndefined()
    await click('Объединить значения')
    const moved = map('A20', org.field_path)
    expect(mappings()).toEqual([company, other, moved])
    await panel.get('[aria-label="Выше · Организация"]').trigger('click')
    expect(mappings()).toEqual([moved, other, company])
    await click('Перенос строки')
    expect(panel.props('separator')).toBe('\n')
    await select('B7')
    await click('Перенести')
    await select('A20')
    await click('Заменить значение')
    expect(mappings()).toEqual([map('A20', 'custom.1')])
  })

  it('различает удаление одной привязки и всех адресов поля', async () => {
    const a = map('B7', 'custom.1')
    const b = map('C8', 'custom.1')
    const c = map('D9', 'custom.1')
    const other = map('B24', 'employee.last_name', true)
    const { click, select, mappings } = setup([a, b, c, other])
    await select('B7')
    await click('Убрать привязку')
    expect(mappings()).toHaveLength(4)
    await click('Убрать привязку')
    expect(mappings()).toEqual([b, c, other])
    await select('C8')
    await click('Убрать привязку')
    await click('Убрать все привязки этого поля (2)')
    expect(mappings()).toEqual([other])
  })

  it.each([
    ['people', 'Фамилия', 'employee.last_name'],
    ['cars', 'Марка', 'car.mark_name'],
    ['items', 'Наименование', 'item.name'],
  ])('для %s предлагает только поля своего списка и повторяемые общие', async (attachmentType, text, path) => {
    const { panel, select, click, mappings } = setup([], { attachmentType })
    await select('B28')
    const names = panel.findAll('.option').map(b => b.text())
    expect(names).toEqual(attachmentType === 'people' ? ['Фамилия', 'Имя'] : [text])
    await click(text)
    await select('I37')
    await click('Общее для всех')
    await click('Организация')
    expect(mappings()).toEqual([map('B24', path, true), map('I24', 'application.organization')])
  })

  it('задаёт независимые границы ТМЦ двумя кликами, затем закрепляет их первым столбцом', async () => {
    const person = map('B24', 'employee.last_name', true)
    const { panel, select, click, mappings } = setup([person])
    await click('ТМЦ')
    await click('Изменить')
    await select('A49')
    await select('B42')
    expect(panel.emitted('highlight').at(-1)).toEqual([{ start: 42, end: 49 }])
    await click('Применить')
    expect(panel.emitted('highlight').at(-1)).toEqual([null])
    await select('B44')
    await click('Наименование')
    expect(mappings()).toEqual([person, map('B42', 'item.name', true)])
    expect(panel.props('form')).toEqual({ listStartRow: 24, listEndRow: 38, maxListRows: 15, itemsMaxListRows: 8 })
    await select('F43')
    await click('Общее для всех')
    await click('Компания')
    expect(mappings().at(-1)).toEqual(map('F42', 'application.company'))
    panel.vm.openRange('items')
    await nextTick()
    const inputs = panel.findAll('input[type="number"]')
    await inputs[0].setValue(35)
    await click('Применить')
    expect(panel.get('[role="alert"]').text()).toContain('пересекаться')
    await inputs[0].setValue(43)
    await click('Применить')
    expect(mappings()).toEqual([person, map('B43', 'item.name', true), map('F43', 'application.company')])
    expect(panel.props('form').itemsMaxListRows).toBe(7)
  })

  it('исключает совмещение поля списка с общим и перенос в соседнюю секцию', async () => {
    const person = map('B24', 'employee.last_name', true)
    const { panel, select, click, mappings } = setup([person, map('I24', 'application.company')])
    await select('B24')
    expect(panel.text()).not.toContain('Добавить поле')
    await click('Перенести')
    await select('B42')
    expect(panel.get('[role="alert"]').text()).toContain('границах')
    await select('I24')
    expect(panel.text()).not.toContain('Объединить значения')
    await click('Заменить значение')
    expect(mappings()).toEqual([{ ...person, cell_ref: 'I24' }])
  })

  it('показывает все привязки ячейки отдельно и возвращается к нужному адресу', async () => {
    const { panel } = setup([
      map('A51', 'application.company'), map('A51', 'custom.1'), map('B24', 'employee.last_name', true),
    ], { mode: 'all' })
    await panel.get('input').setValue('a51')
    expect(panel.findAll('[data-bind-ref="A51"]')).toHaveLength(2)
    await panel.get('input').setValue('фам')
    await panel.get('button.bind').trigger('click')
    expect(panel.emitted('select').at(-1)).toEqual(['B24'])
    expect(panel.props('mode')).toBe('edit')
  })

  it('учитывает верхнюю границу версии', () => {
    expect(validCell('IV10000')).toBe(true)
    expect(validCell('IW1')).toBe(false)
    expect(validCell('A10001')).toBe(false)
  })
})
