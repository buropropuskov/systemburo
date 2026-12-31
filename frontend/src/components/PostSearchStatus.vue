<template>
  <div
    v-if="pending"
    class="post-search-pending"
  >
    <LoaderSpinner label="Поиск…" />
  </div>
  <div
    v-else-if="failure"
    class="post-failure"
    role="status"
  >
    <span>{{ failure === 'access' ? 'Нет доступа к поиску' : 'Не удалось выполнить поиск' }}</span>
    <button
      v-if="failure === 'retry'"
      type="button"
      class="lk-button lk-button--secondary"
      @click="$emit('retry')"
    >
      Повторить
    </button>
  </div>
  <div
    v-else
    class="no-data-message"
  >
    {{ emptyLabel }}
  </div>
</template>

<script setup>
import LoaderSpinner from './ui/LoaderSpinner.vue';

defineProps({
  pending: Boolean,
  failure: { type: String, default: null },
  emptyLabel: { type: String, required: true },
});
defineEmits(['retry']);
</script>

<style scoped>
.post-search-pending,
.post-failure,
:where(.no-data-message) {
  text-align: center;
  color: var(--text-muted);
  padding: 40px 20px;
  margin: 0;
  font-size: 14px;
  flex-grow: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

.post-failure {
  flex-direction: column;
  gap: 12px;
}

.post-failure span {
  text-wrap: balance;
}

@media (max-width: 767.98px) {
  .post-failure .lk-button {
    min-height: 44px;
  }
}
</style>
