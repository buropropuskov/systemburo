<template>
  <section
    class="form__submit-bar draft-outcome"
    aria-label="Результат отправки"
    data-testid="create-app-accepted-changes"
    aria-live="polite"
  >
    <div class="draft-title">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <circle
          cx="12"
          cy="12"
          r="9"
        />
        <path d="m8 12 3 3 5-6" />
      </svg>
      <strong>Заявка №&nbsp;{{ result.number }} отправлена</strong>
    </div>
    <div class="draft-text">
      {{ description }}
    </div>
    <button
      type="button"
      class="lk-button lk-button--primary draft-action"
      data-testid="create-app-start-new"
      :disabled="result.checking"
      @click="$emit('start')"
    >
      {{ result.unchecked ? 'Проверить файлы' : 'Начать новую заявку с правками' }}
    </button>
    <div
      v-if="!result.unchecked"
      class="draft-note"
    >
      {{ note }}
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  result: { type: Object, required: true },
  files: { type: Array, required: true },
});
defineEmits(['start']);
const description = computed(() => {
  const { result, files } = props;
  if (result.unchecked) return 'Правки остались в этой вкладке. Перед новой заявкой нужно проверить, какие файлы уже отправлены.';
  const previous = result.name && files.some(file => file.name === result.name)
    ? 'В заявку вошла первая версия файла «' + result.name + '». '
    : result.hadFiles ? 'Прежние файлы вошли в отправленную заявку. ' : '';
  if (files.length === 1) return previous + 'Новый файл и правки остались в этой вкладке.';
  if (files.length) return previous + 'Новые файлы и правки остались в этой вкладке.';
  return previous + 'Правки остались в этой вкладке. В отправленную заявку они не вошли.';
});
const note = computed(() => {
  if (!props.files.length) return 'Кнопка не отправит заявку. Для отправки нужно заново подтвердить данные.';
  const subject = props.files.length === 1 ? 'Новый файл загрузится' : 'Новые файлы загрузятся';
  return subject + ', когда вы подтвердите данные и нажмёте «Отправить заявку».';
});
</script>

<style scoped>
.form__submit-bar.draft-outcome {
    gap: 11px;
    padding: 16px;
    overflow-wrap: anywhere;
}
.draft-title { display: flex; align-items: center; gap: 7px; color: var(--success-text); font-size: 14px; line-height: 1.35; letter-spacing: -.15px; }
.draft-title strong { font-weight: 600; }
.draft-title svg { height: 20px; width: 20px; flex-shrink: 0; }
.draft-text { color: var(--text); font-size: 14px; font-weight: 450; line-height: 1.42; }
.draft-note { color: var(--text-muted); font-size: 12px; line-height: 1.45; }
.draft-outcome .draft-action { font-size: 13px; font-weight: 600; padding: 10px; width: 100%; min-height: 44px; }
@media (min-width: 993px) {
    .form__submit-bar.draft-outcome { min-width: 365px; max-width: 365px; }
}
@media (max-width: 420px) {
    .form__submit-bar.draft-outcome { padding: 14px; gap: 10px; }
    .draft-outcome .draft-action { font-size: clamp(11px, 3.35vw, 13px); padding-inline: 6px; }
}
</style>
