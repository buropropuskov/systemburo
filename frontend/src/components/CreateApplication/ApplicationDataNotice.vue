<template>
  <div class="application-data-notice">
    <label class="application-data-notice__label">
      <input
        :checked="modelValue"
        :aria-required="required || undefined"
        :data-testid="testId"
        type="checkbox"
        @change="$emit('update:modelValue', $event.target.checked)"
      >
      <span>{{ label }}<span v-if="required" class="required" aria-hidden="true"> *</span></span>
    </label>
    <div v-if="revision || loadCurrent" class="application-data-notice__document">
      <ApplicationDocumentLink :revision="revision" :load-current="loadCurrent" :modal-z-index="modalZIndex" />
    </div>
  </div>
</template>

<script setup>
import ApplicationDocumentLink from './ApplicationDocumentLink.vue';

defineProps({
  modelValue: { type: Boolean, default: false },
  label: { type: String, required: true },
  testId: { type: String, required: true },
  required: { type: Boolean, default: false },
  revision: { type: Object, default: null },
  loadCurrent: { type: Boolean, default: false },
  modalZIndex: { type: Number, default: 1000 },
});
defineEmits(['update:modelValue']);
</script>

<style scoped>
.application-data-notice {
  --notice-checkbox-column: 20px;
  --notice-gap: 10px;
  min-width: 0;
  font-size: 13px;
  line-height: 1.35;
  color: var(--text);
}

.application-data-notice__label {
  display: grid;
  grid-template-columns: var(--notice-checkbox-column) minmax(0, 1fr);
  align-items: start;
  gap: var(--notice-gap);
  cursor: pointer;
}

.application-data-notice__label input {
  width: 18px;
  height: 18px;
  margin: 0;
  cursor: pointer;
  accent-color: var(--accent-text);
}

.application-data-notice__document {
  margin: 4px 0 0 calc(var(--notice-checkbox-column) + var(--notice-gap));
}

.required {
  color: var(--danger-text);
}
</style>
