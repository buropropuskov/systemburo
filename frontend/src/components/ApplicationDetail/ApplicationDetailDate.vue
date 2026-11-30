<template>
  <div class="detail-datetime">
    <span>{{ formatDateTime(value) }}</span>
    <span v-if="fullDay" ref="daySlot" class="weekday" :title="compact ? fullDay : undefined">
      <span ref="fullLabel" class="weekday-full" :class="{ 'weekday-full--hidden': compact }">{{ fullDay }}</span>
      <span v-if="compact" class="weekday-short" aria-hidden="true">{{ shortDay }}</span>
    </span>
  </div>
</template>

<script setup>
import { computed, ref, watchEffect } from 'vue';
import { formatDateTime, weekdayName } from '@/utils/datetime';

const props = defineProps({ value: { type: String, default: null } });
const fullDay = computed(() => weekdayName(props.value));
const shortDay = computed(() => weekdayName(props.value, { short: true }));
const daySlot = ref(null);
const fullLabel = ref(null);
const compact = ref(false);

watchEffect((onCleanup) => {
  const slot = daySlot.value;
  const label = fullLabel.value;
  if (!slot || !label || typeof ResizeObserver !== 'function') return;

  const measure = () => {
    compact.value = label.getBoundingClientRect().width > slot.getBoundingClientRect().width;
  };
  const observer = new ResizeObserver(measure);
  observer.observe(slot);
  observer.observe(label);
  measure();
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
</script>

<style scoped>
.detail-datetime {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 15px;
  font-weight: 500;
  line-height: 1.2;
  color: var(--text-muted);
}

.weekday {
  position: relative;
}

.weekday-full {
  display: block;
  width: max-content;
}

.weekday-full--hidden {
  opacity: 0;
}

.weekday-short {
  position: absolute;
  inset: 0 auto auto 0;
}

@media (max-width: 767.98px) {
  .detail-datetime {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    flex: 1 1 0;
    min-width: 0;
    gap: 6px;
    margin-inline-end: 2px;
    font-size: 14px;
    white-space: nowrap;
  }

  .weekday {
    overflow: hidden;
  }
}
</style>
