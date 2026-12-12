<script setup>
import AppIcon from '@/components/icons/AppIcon.vue'
defineProps({
  cell: { type: String, default: '' }, cellTitle: { type: String, default: '' }, isList: Boolean, secondary: Boolean, startItems: { type: Number, default: 0 },
  single: { type: String, default: '' }, fields: { type: Array, required: true }, editing: { type: Object, default: null }, refs: { type: Function, required: true },
})
const search = defineModel('search', { type: String, required: true })
const common = defineModel('common', { type: Boolean, required: true })
const emit = defineEmits(['choose'])
</script>
<template>
  <div class="binding-step">
    <h3>{{ cell ? cellTitle : 'Добавить привязку' }}</h3>
    <p v-if="!cell">
      Выберите поле, затем ячейку на листе.
    </p>
    <p v-else>
      {{ isList ? 'Значение для каждой строки списка' : 'Что подставить в эту ячейку?' }}
    </p>
    <label class="search">
      <AppIcon
        name="search"
        :size="17"
      />
      <input
        v-model="search"
        type="search"
        class="lk-input"
        placeholder="Поиск по названию"
        aria-label="Поиск по названию"
      >
    </label>
    <div
      v-if="isList && (!secondary || startItems)"
      class="pills"
    >
      <button
        type="button"
        :aria-pressed="!common"
        @click="common = false"
      >
        {{ single }}
      </button>
      <button
        type="button"
        :aria-pressed="common"
        @click="common = true"
      >
        Общее для всех
      </button>
    </div>
    <p v-if="isList && common">
      Значение повторится в каждой строке списка.
    </p>
    <p v-if="!fields.length">
      Подходящих полей нет.
    </p>
    <div
      v-for="group in fields"
      :key="group.group"
    >
      <h4 v-if="!isList || common">
        {{ group.label }}
      </h4>
      <button
        v-for="field in group.fields"
        :key="field.path"
        type="button"
        class="option"
        :class="{ selected: editing?.mapping.field_path === field.path }"
        :data-bind-ref="refs(field.path)[0]"
        @click="emit('choose',field)"
      >
        {{ field.label }}
        <span>{{ refs(field.path).join(', ') }}</span>
      </button>
    </div>
  </div>
</template>
