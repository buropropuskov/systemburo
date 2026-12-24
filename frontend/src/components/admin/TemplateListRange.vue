<script setup>
import { computed } from 'vue'
import BaseDropdown from '@/components/ui/BaseDropdown.vue'
import { countRows } from './templateBindingRows'
defineProps({ pickingEnd: Boolean, secondary: Boolean })
const draft = defineModel({ type: Object, required: true })
const emit = defineEmits(['apply', 'cancel'])
const options = computed(() => [
  { id: 'auto', name: 'По границам списка · ' + Math.max(0, countRows(draft.value) || 0) },
  { id: 'custom', name: 'Указать число строк' },
])

</script>
<template>
  <div class="binding-step">
    <h3>Границы списка</h3>
    <p>{{ pickingEnd ? 'Выберите последнюю строку на листе.' : 'Выделите строки на листе или введите их номера. Заголовок в список не входит.' }}</p>
    <div class="nums">
      <label>Первая строка<input
        v-model.number="draft.start"
        class="lk-input"
        type="number"
        min="1"
        max="10000"
      ></label>
      <label>Последняя строка<input
        v-model.number="draft.end"
        class="lk-input"
        type="number"
        min="1"
        max="10000"
      ></label>
    </div>
    <template v-if="draft.start && draft.end && countRows(draft) > 0">
      <h4>Строк в бланке · {{ countRows(draft) }}</h4>
      <p>Если список длиннее, появятся новые строки. Содержимое под таблицей сдвинется вниз.</p>
    </template>
    <div
      v-if="!secondary"
      class="unit"
    >
      <h4>Строк до расширения</h4>
      <BaseDropdown
        :options="options"
        :model-value="draft.custom ? 'custom' : 'auto'"
        @update:model-value="draft.custom = $event === 'custom'"
      />
      <input
        v-if="draft.custom"
        v-model.number="draft.limit"
        class="lk-input"
        type="number"
        aria-label="Строк до расширения"
        min="1"
        :max="countRows(draft)"
      >
    </div>
    <div class="flex">
      <button
        type="button"
        class="lk-button lk-button--primary"
        @click="emit('apply')"
      >
        Применить
      </button>
      <button
        type="button"
        class="text"
        @click="emit('cancel')"
      >
        Отмена
      </button>
    </div>
  </div>
</template>
