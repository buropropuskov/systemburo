<template>
  <div
    ref="marker"
    class="attachment-marker"
    aria-hidden="true"
  />
  <div class="create__blank-sticky">
    <div
      v-if="stuck"
      ref="band"
      class="create__blank-band"
    >
      <slot />
    </div>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps({ getSelector: { type: Function, required: true } });
const marker = ref(null);
const band = ref(null);
const stuck = ref(false);
let observer;

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return;
  // При переходе сразу к концу длинного списка маркер может перескочить
  // экран. Исчезновение самого списка тоже запускает проверку.
  observer = new IntersectionObserver(([entry]) => {
    if (!marker.value) return;
    stuck.value = marker.value.getBoundingClientRect().top < (entry.rootBounds?.top ?? 0);
  }, { rootMargin: '-56px 0px 0px 0px' });
  observer.observe(marker.value);
  const selector = props.getSelector();
  if (selector instanceof Element) observer.observe(selector);
});

onBeforeUnmount(() => observer?.disconnect());
defineExpose({ getHeight: () => band.value?.offsetHeight ?? 0 });
</script>

<style scoped>
.attachment-marker { height: 0; }
.create__blank-sticky { display: none; }

@media (max-width: 767.98px) {
    .attachment-marker {
        position: relative;
        top: var(--form-gap);
    }

    /* Подложка доходит до краёв экрана и не сдвигает поля при прокрутке. */
    .create__blank-sticky {
        display: block;
        position: sticky;
        top: var(--mobile-header-height);
        z-index: 5;
        height: 0;
        margin-inline: calc(-1 * var(--gutter));
    }

    .create__blank-band {
        display: flex;
        justify-content: center;
        padding: 8px var(--gutter);
        background: color-mix(in srgb, var(--surface) 82%, transparent);
        -webkit-backdrop-filter: blur(6px);
        backdrop-filter: blur(6px);
        border-bottom: 1px solid var(--border);
    }
}
</style>
