<script setup>
import TemplateListRange from './TemplateListRange.vue'
import TemplateFieldPicker from './TemplateFieldPicker.vue'
import { computed, ref, watch } from 'vue'
import BaseModal from '@/components/ui/BaseModal.vue'
import BaseDropdown from '@/components/ui/BaseDropdown.vue'
import AppIcon from '@/components/icons/AppIcon.vue'
import { col } from './templateBindingRows'
import { useTemplateBindings } from './useTemplateBindings'

const props = defineProps({
  modelValue: { type: Array, required: true },
  fieldGroups: { type: Array, required: true },
  attachmentType: { type: String, required: true },
  form: { type: Object, required: true },
  separator: { type: String, default: ', ' },
  activeCell: { type: String, default: '' },
  mode: { type: String, default: 'edit' },
})
const emit = defineEmits(['update:modelValue', 'update:form', 'update:separator', 'select', 'highlight', 'mode'])
const {
  section, tab, tabs, view, cell, search, common, error, editing, pending, target, removing,
  isList, secondary, range, startItems, entries, rows, current, fields, allGroups,
  label, refs, occupied, duplicate, mayMerge, draft, pickingEnd, reset, selectTab, showList, openCell,
  pick, choose, beginMove, place, onCellClick, reorder, remove, openRange, applyRange,
} = useTemplateBindings(props, emit)
const rangeOpen = computed(() => view.value === 'range')
defineExpose({ onCellClick, openRange, reset, rangeOpen })

const panel = ref(null)
const custom = ref(false)
const separators = [
  { id: 'comma', name: 'Запятая и пробел', value: ', ' },
  { id: 'space', name: 'Пробел', value: ' ' },
  { id: 'newline', name: 'Перенос строки', value: '\n' },
  { id: 'custom', name: 'Свой разделитель' },
]
const separatorId = computed(() => custom.value ? 'custom'
  : separators.find(s => s.value === props.separator)?.id || 'custom')
function setSeparator(id) {
  custom.value = id === 'custom'
  if (!custom.value) emit('update:separator', separators.find(s => s.id === id).value)
}
watch([view, section, cell, () => props.mode], () => {
  if (panel.value) panel.value.scrollTop = 0
  custom.value = false
})
const examples = {
  'application.organization': 'Строительное управление',
  'application.application_number': '123',
  'application.sender.full_name': 'Отправитель',
  'application.sender.phone': '+7 (000) 000-00-00',
  'application.sender.position': 'инженер',
  'employee.position': 'инженер',
  'employee.row_number': '1',
  'item.name': 'Кабель',
  'item.count': '4',
  'car.mark_name': 'Легковой автомобиль',
}
const example = computed(() => current.value.map(e => examples[e.mapping.field_path] || e.title).join(props.separator))
const cellTitle = computed(() => isList.value ? 'Столбец ' + col(cell.value) : 'Ячейка ' + cell.value)
const fromList = ref(false)
function openBinding(dest, key) {
  fromList.value = props.mode === 'all'
  openCell(dest, key)
}
function back() {
  if (view.value === 'pick' && current.value.length) return openCell(cell.value, section.value)
  if (view.value === 'place' && editing.value) return openCell(cell.value, section.value)
  showList()
  if (fromList.value) emit('mode', 'all')
  fromList.value = false
}
watch(() => props.mode, value => { if (value === 'all') fromList.value = false })
</script>

<template>
  <aside
    ref="panel"
    class="binding-panel"
    aria-label="Привязки бланка"
  >
    <section
      v-if="mode === 'all'"
      class="pad"
    >
      <div class="row">
        <h3>Все привязки</h3>
        <span class="chip">{{ modelValue.length }}</span>
      </div>
      <label class="search">
        <AppIcon
          name="search"
          :size="16"
        />
        <input
          v-model="search"
          type="search"
          class="lk-input"
          placeholder="Поиск по полю или адресу"
          aria-label="Поиск по полю или адресу"
        >
      </label>
      <p v-if="!allGroups.length">
        {{ search ? 'Совпадений нет.' : 'У бланка пока нет привязок.' }}
      </p>
      <div
        v-for="group in allGroups"
        :key="group.key"
      >
        <h4>{{ group.label }}</h4>
        <div class="bindings">
          <button
            v-for="entry in group.rows"
            :key="entry.index"
            type="button"
            class="bind"
            :class="{ selected: activeCell === entry.cell }"
            :title="entry.title"
            :data-bind-ref="entry.cell"
            @click="openBinding(entry.cell, entry.key)"
          >
            <b>{{ entry.cell }}</b>
            <span>{{ entry.title }}</span>
          </button>
        </div>
      </div>
      <button
        type="button"
        class="text add"
        @click="emit('mode', 'edit')"
      >
        К настройкам
      </button>
    </section>
    <template v-else-if="view === 'list'">
      <div class="tabs">
        <button
          v-for="group in tabs"
          :key="group.key"
          type="button"
          :aria-pressed="group.key === section"
          @click="selectTab(group.key)"
        >
          {{ group.label }}
        </button>
      </div>
      <div class="side">
        <div class="row">
          <h3>{{ tab.title }}</h3>
          <button
            v-if="isList"
            type="button"
            class="text"
            @click="openRange(secondary ? 'items' : 'primary')"
          >
            Изменить
          </button>
          <button
            v-else
            type="button"
            class="text"
            @click="pick(null, true)"
          >
            Добавить
          </button>
        </div>
        <p v-if="!isList">
          Выберите ячейку на листе или поле в списке.
        </p>
        <p v-else-if="!range">
          Укажите границы списка и добавьте первый столбец.
        </p>
        <p
          v-else-if="secondary && startItems && !form.itemsMaxListRows"
          class="danger"
        >
          Укажите границы списка ТМЦ для заполнения бланка.
        </p>
        <p v-else>
          Строки {{ range.start }}–{{ range.end }} · дальше список расширится
          <span
            v-if="secondary && !startItems"
            class="hint"
          >Для сохранения границ добавьте столбец ТМЦ.</span>
        </p>
        <template v-if="rows.length">
          <div class="maphead">
            {{ isList ? 'Столбец' : 'Ячейка' }}<span>Что подставить</span>
          </div>
          <div class="bindings">
            <button
              v-for="entry in rows"
              :key="entry.ref"
              type="button"
              class="bind"
              :class="{ selected: activeCell === entry.ref }"
              :title="entry.title"
              :data-bind-ref="entry.ref"
              @click="openBinding(entry.ref, section)"
            >
              <b>{{ isList ? col(entry.ref) : entry.ref }}</b>
              <span>{{ entry.title }}</span>
            </button>
          </div>
        </template>
        <button
          v-if="isList"
          type="button"
          class="text add"
          @click="pick(null, true)"
        >
          {{ range ? '＋ Добавить столбец' : '＋ Задать границы' }}
        </button>
        <button
          v-if="entries.some(e => e.key === 'legacy')"
          class="text danger add"
          type="button"
          @click="emit('mode', 'all')"
        >
          Проверить привязки другого типа
        </button>
      </div>
    </template>
    <section
      v-else
      class="pad"
    >
      <div class="section-top">
        <span>{{ fromList ? 'Все привязки' : tab.label }}</span>
        <button
          type="button"
          class="back"
          @click="back"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M15 18L9 12L15 6"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          Назад
        </button>
      </div>
      <TemplateFieldPicker
        v-if="view === 'pick'"
        v-model:search="search"
        v-model:common="common"
        :cell="cell"
        :cell-title="cellTitle"
        :is-list="isList"
        :has-transport="fieldGroups.some(group => group.group === 'app_cars' && group.fields.some(field => !field.is_list))"
        :secondary="secondary"
        :start-items="startItems"
        :single="tab.single"
        :fields="fields"
        :editing="editing"
        :refs="refs"
        @choose="choose"
      />
      <template v-else-if="view === 'place'">
        <h3>{{ editing ? 'Перенести привязку' : 'Добавить привязку' }}</h3>
        <p>Выберите на листе ячейку для поля «{{ label(pending.field_path) }}».</p>
        <template v-if="target">
          <div class="shift">
            <template v-if="editing">
              <b :data-bind-ref="editing.cell">{{ editing.cell }}</b> →
            </template>
            <b :data-bind-ref="target">{{ target }}</b>
          </div>
          <h4>В {{ target }} уже есть «{{ occupied.map(e => e.title).join('», «') }}»</h4>
          <p>Выберите другое место на листе или решите, как заполнить эту ячейку.</p>
          <div class="actions">
            <button
              v-if="mayMerge"
              type="button"
              class="lk-button lk-button--primary"
              :disabled="duplicate"
              @click="place(false)"
            >
              Объединить значения
            </button>
            <button
              type="button"
              class="lk-button lk-button--ghost"
              @click="place(true)"
            >
              Заменить значение
            </button>
          </div>
        </template>
        <button
          type="button"
          class="text add"
          @click="back"
        >
          {{ editing ? 'Отменить перенос' : 'Отмена' }}
        </button>
      </template>
      <TemplateListRange
        v-else-if="view === 'range'"
        v-model="draft"
        :picking-end="pickingEnd"
        :secondary="secondary"
        @apply="applyRange"
        @cancel="showList()"
      />
      <template v-else-if="view === 'card'">
        <h3>{{ cellTitle }}</h3>
        <p>{{ current.length > 1 ? 'Поля выводятся в указанном порядке.' : isList ? 'Значение подставляется в каждой строке.' : 'Данные подставляются один раз.' }}</p>
        <div class="bindings">
          <div
            v-for="(entry, i) in current"
            :key="entry.index"
            class="bind"
            :data-bind-ref="cell"
          >
            <b>{{ i + 1 }}</b>
            <button
              type="button"
              class="name"
              :title="'Изменить поле «' + entry.title + '»'"
              @click="pick(entry)"
            >
              {{ entry.title }}
            </button>
            <div class="tools">
              <button
                v-if="current.length === 1"
                type="button"
                class="text"
                @click="pick(entry)"
              >
                Изменить
              </button>
              <template v-else>
                <button
                  v-if="i > 0"
                  type="button"
                  :aria-label="'Выше · ' + entry.title"
                  @click="reorder(i, -1)"
                >
                  ↑
                </button>
                <button
                  v-if="i + 1 < current.length"
                  type="button"
                  :aria-label="'Ниже · ' + entry.title"
                  @click="reorder(i, 1)"
                >
                  ↓
                </button>
                <button
                  type="button"
                  :aria-label="'Убрать · ' + entry.title"
                  @click="removing = entry"
                >
                  ×
                </button>
              </template>
            </div>
          </div>
        </div>
        <button
          v-if="!current.some(e => e.mapping.is_list_field)"
          type="button"
          class="text add"
          @click="pick()"
        >
          ＋ Добавить поле
        </button>
        <template v-if="current.length > 1">
          <h4>Разделитель для всего бланка</h4>
          <BaseDropdown
            :options="separators"
            :model-value="separatorId"
            @update:model-value="setSeparator"
          />
          <input
            v-if="separatorId === 'custom'"
            class="lk-input"
            maxlength="20"
            :value="separator"
            aria-label="Свой разделитель"
            @input="emit('update:separator', $event.target.value)"
          >
        </template>
        <div class="example">
          <strong>Пример заполнения</strong>
          <p>{{ example }}</p>
        </div>
        <div
          v-if="current.length === 1"
          class="flex"
        >
          <button
            class="text"
            type="button"
            @click="beginMove(current[0])"
          >
            Перенести
          </button>
          <button
            class="text danger"
            type="button"
            @click="removing = current[0]"
          >
            Убрать привязку
          </button>
        </div>
        <template v-else>
          <button
            v-for="entry in current"
            :key="entry.index"
            type="button"
            class="text move"
            @click="beginMove(entry)"
          >
            Перенести «{{ entry.title }}»
          </button>
        </template>
      </template>
      <p
        v-if="error"
        class="danger"
        role="alert"
      >
        {{ error }}
      </p>
    </section>
    <BaseModal
      :show="!!removing"
      title="Убрать привязку?"
      width="525px"
      :z-index="3200"
      @close="removing = null"
    >
      <div class="remove-body">
        <template v-if="removing">
          В ячейку {{ removing.cell }} больше не будет подставляться поле «{{ removing.title }}». Остальные привязки сохранятся.
          <button
            v-if="refs(removing.mapping.field_path).length > 1"
            type="button"
            class="text danger add"
            @click="remove(true)"
          >
            Убрать все привязки этого поля ({{ refs(removing.mapping.field_path).length }})
          </button>
        </template>
      </div>
      <template #actions>
        <button
          type="button"
          class="lk-button lk-button--ghost"
          @click="removing = null"
        >
          Отмена
        </button>
        <button
          type="button"
          class="lk-button lk-button--primary remove"
          @click="remove(false)"
        >
          Убрать привязку
        </button>
      </template>
    </BaseModal>
  </aside>
</template>

<style scoped>
.binding-panel {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  border-left: 1px solid var(--border);
  color: var(--text);
  font-size: 14px;
  overflow-wrap: anywhere;
  container-type: inline-size;
}
.binding-panel :deep(h3), .binding-panel :deep(h4), .binding-panel :deep(p) { margin: 0; }
.binding-panel :deep(button:not(.lk-button, .base-dropdown__button, .base-dropdown__item)), .text {
  background: none;
  border: none;
  padding: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
  text-align: left;
}
.binding-panel :deep(button:not(.lk-button, .base-dropdown__button, .base-dropdown__item):hover), .binding-panel :deep(.text), .remove-body .text { color: var(--accent-text); }
.binding-panel :deep(.text), .remove-body .text { color: var(--accent-text); font-weight: 550; }
.binding-panel :deep(.danger), .remove-body .danger { color: var(--danger-text); }
.binding-panel :deep(button:focus-visible) { outline: 2px solid var(--accent); outline-offset: -2px; }
.binding-panel :deep(.tabs), .binding-panel :deep(.row), .binding-panel :deep(.bind), .binding-panel :deep(.flex), .binding-panel :deep(.tools), .binding-panel :deep(.pills), .binding-panel :deep(.shift), .binding-panel :deep(.option), .binding-panel :deep(.search) { display: flex; align-items: center; }
.binding-panel :deep(.tabs) { gap: 24px; padding: 0 26px; border-bottom: 1px solid var(--border); }
.binding-panel :deep(.tabs button:not(.lk-button)) {
  font-weight: 550;
  padding: 17px 0 15px;
  border-bottom: 3px solid transparent;
  white-space: nowrap;
  color: var(--text-muted);
}
.binding-panel :deep(.tabs button[aria-pressed=true]:not(.lk-button)) { border-color: var(--accent); color: var(--accent-text); }
.binding-panel :deep(.side) { padding: 19px 24px; }
.binding-panel :deep(.side p) { margin: 6px 0 21px; font-size: 13px; color: var(--text-muted); }
.binding-panel :deep(.hint) { display: block; margin-top: 6px; }
.binding-panel :deep(.row) { justify-content: space-between; gap: 10px; }
.binding-panel :deep(.row h3) { font-size: 15px; }
.binding-panel :deep(.row button) { white-space: nowrap; }
.binding-panel :deep(.maphead) { display: flex; gap: 15px; font-size: 12px; margin-bottom: 8px; color: var(--text-muted); font-weight: 550; }
.binding-panel :deep(.bindings) { border: 1px solid var(--border); border-radius: 14px; overflow: hidden; }
.binding-panel :deep(.bindings .bind), .binding-panel :deep(.bindings button.bind) { width: 100%; gap: 25px; padding: 0 15px; min-height: 40px; }
.binding-panel :deep(.bindings .bind + .bind) { border-top: 1px solid var(--border); }
.binding-panel :deep(.bind b) { flex-shrink: 0; white-space: nowrap; min-width: 24px; font-weight: 650; text-align: center; }
.binding-panel :deep(.bind span), .binding-panel :deep(.bind .name) { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; padding: 8px 0; min-width: 0; line-height: 1.4; }
.binding-panel :deep(button.selected), .binding-panel :deep(.option:hover), .binding-panel :deep(.bindings button.bind:hover) {
  background: var(--accent-tint);
  color: var(--accent-text);
}
.binding-panel .section-top { display: flex; align-items: center; justify-content: space-between; color: var(--text-muted); font-weight: 550; gap: 12px; white-space: nowrap; }
.binding-panel .section-top .back {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 25px;
  padding: 0 12px;
  color: var(--accent-text);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 50px;
  font-size: 14px;
  font-weight: 500;
}
.binding-panel .section-top .back:hover { background: var(--surface-2); border-color: var(--accent); }
.binding-panel :deep(.binding-step) { margin-top: 18px; }
.binding-panel :deep(.binding-step .car-info) { margin: 4px 0 10px; font-size: 13px; }
.binding-panel :deep(.side .bindings .bind b) { width: 32px; text-align: left; }
.binding-panel :deep(.side .bindings button.bind) { gap: 13px; }
@media (max-width: 850px) {
  .binding-panel :deep(.pad) { padding: 16px; }
  .binding-panel :deep(.binding-step) { margin-top: 12px; }
  .binding-panel :deep(.binding-step .search) { margin: 14px 0 12px; }
  .binding-panel :deep(.binding-step .pills) { margin: 12px 0; }
  .binding-panel :deep(.binding-step h4) { margin: 15px 0 5px; }
}
.binding-panel :deep(.add), .remove-body .add { display: block; margin: 17px 0 20px; }
.binding-panel :deep(.pad) { padding: 24px; }
.binding-panel :deep(.pad h3) { font-size: 19px; letter-spacing: -.3px; }
.binding-panel :deep(.pad h3:not(:first-child)) { margin-top: 22px; }
.binding-panel :deep(.pad h4) { font-size: 14px; margin: 21px 0 10px; }
.binding-panel :deep(.pad p) { color: var(--text-muted); line-height: 1.55; margin: 9px 0 20px; }
.binding-panel :deep(.pad .danger) { color: var(--danger-text); }
.binding-panel :deep(.pad .bindings .bind) { gap: 13px; }
.binding-panel :deep(.pad .bind b) { min-width: 35px; }
.binding-panel :deep(.tools) { margin-left: auto; color: var(--text-muted); font-size: 13px; white-space: nowrap; }
.binding-panel :deep(.tools button:not(.lk-button)) { min-width: 24px; height: 36px; text-align: center; }
.binding-panel :deep(.chip) { font-size: 12px; color: var(--text-muted); padding: 5px 11px; background: var(--surface-2); border-radius: 24px; }
.binding-panel :deep(.flex), .binding-panel :deep(.shift) { gap: 18px; flex-wrap: wrap; }
.binding-panel :deep(.search) { position: relative; margin: 19px 0 20px; color: var(--text-muted); }
.binding-panel :deep(.search svg) { position: absolute; left: 14px; pointer-events: none; }
.binding-panel :deep(.lk-input) {
  margin: 10px 0 0;
  color: var(--text);
  padding: 12px 14px;
  min-height: 44px;
  font: inherit;
  background: var(--surface-2);
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.binding-panel :deep(.search .lk-input) { margin: 0; padding-left: 42px; }
.binding-panel :deep(.lk-input:focus) { border-color: var(--accent); }
.binding-panel :deep(.pills) { gap: 5px; padding: 4px; border-radius: 30px; background: var(--surface-2); border: 1px solid var(--border); margin: 16px 0 21px; }
.binding-panel :deep(.pills button:not(.lk-button)) { flex: 1; text-align: center; font-weight: 550; font-size: 13px; padding: 9px 8px; border-radius: 24px; }
.binding-panel :deep(.pills button[aria-pressed=true]:not(.lk-button)) { color: var(--accent-text); background: var(--accent-tint-solid); }
.binding-panel :deep(button.option) { justify-content: space-between; padding: 11px 14px; border-radius: 11px; width: 100%; gap: 8px; }
.binding-panel :deep(.option span) { font-size: 12px; color: var(--text-muted); max-width: 38%; }
.binding-panel :deep(.example) { border-radius: 15px; background: var(--surface-2); padding: 17px; margin: 20px 0; }
.binding-panel :deep(.example p) { margin: 6px 0 0; white-space: pre-wrap; }
.binding-panel :deep(.example strong) { font-size: 13px; }
.binding-panel :deep(.move) { display: block; margin-bottom: 12px; }
.binding-panel :deep(.shift b) { padding: 9px 22px; border-radius: 12px; background: var(--accent-tint); color: var(--accent-text); }
.binding-panel :deep(.actions) { display: grid; gap: 12px; justify-items: start; }
.binding-panel :deep(.nums) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; font-size: 13px; margin-bottom: 18px; }
.binding-panel :deep(.nums .lk-input) { font-weight: 600; font-size: 15px; }
.binding-panel :deep(.unit) { padding-bottom: 19px; border-top: 1px solid var(--border); }
.remove-body { padding: 19px 26px 26px; line-height: 1.55; overflow-wrap: anywhere; color: var(--text-muted); }
.lk-button.remove { background: var(--danger); border-color: var(--danger); color: white; }
.binding-panel:has(.base-dropdown[data-dropdown-open="true"]) {
  container-type: size;
  scroll-snap-type: y mandatory;
}
.binding-panel :deep(.base-dropdown[data-dropdown-open="true"]) { scroll-snap-align: center; }
.binding-panel :deep(.base-dropdown__menu) {
  position: static;
  margin-top: 5px;
  max-height: calc(100cqh - 48px);
}
.binding-panel :deep(.base-dropdown__options) { overscroll-behavior: contain; }
@container (max-width: 355px) {
  .binding-panel .tabs { gap: 14px; padding: 0 12px; font-size: 13px; }
  .binding-panel .side, .binding-panel .pad { padding: 16px 12px; }
  .binding-panel .bindings .bind, .binding-panel .bindings button.bind { gap: 12px; padding-inline: 8px; }
  .binding-panel .pad .bind b { min-width: 22px; }
  .binding-panel :deep(.pills button:not(.lk-button)) { padding-inline: 2px; font-size: 12px; }
}
</style>
