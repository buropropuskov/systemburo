<template>
  <nav
    class="modal-tabs"
    role="tablist"
  >
    <button
      v-for="tab in tabs"
      :key="tab.id"
      type="button"
      class="modal-tab"
      :class="{ 'modal-tab--active': modelValue === tab.id }"
      role="tab"
      :aria-selected="modelValue === tab.id"
      :data-testid="'user-tab-' + tab.id"
      @click="$emit('update:modelValue', tab.id)"
    >
      {{ tab.title }}
    </button>
  </nav>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  modelValue: { type: String, required: true },
  showDevices: Boolean,
});
defineEmits(['update:modelValue']);
const tabs = computed(() => {
  const items = [
    { id: 'profile', title: 'Профиль' },
    { id: 'logins', title: 'История входов' },
  ];
  if (props.showDevices) items.push({ id: 'devices', title: 'Устройства' });
  return items;
});
</script>

<style scoped>
/* Вкладки модалки редактирования */
.modal-tabs {
  display: flex;
  overflow-x: auto;
  flex-shrink: 0;
  gap: 4px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
}

.modal-tab {
  white-space: nowrap;
  flex-shrink: 0;
  border: none;
  background: none;
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-muted);
  padding: 8px 16px 12px;
  cursor: pointer;
  position: relative;
  transition: color 0.15s ease;
}

.modal-tab:hover {
  color: var(--text);
}

.modal-tab--active {
  color: var(--accent-text);
}

.modal-tab--active::after {
  content: '';
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: -1px;
  height: 3px;
  border-radius: 3px 3px 0 0;
  background: var(--accent);
}
</style>
