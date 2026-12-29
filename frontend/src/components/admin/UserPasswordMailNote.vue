<template>
  <p
    class="field-note"
    data-testid="change-password-mail-note"
    role="status"
  >
    <strong v-if="message">{{ message }}</strong>
    {{ note }}
  </p>
  <div
    v-if="check || restore"
    class="mail-actions"
  >
    <button
      v-if="check"
      type="button"
      class="lk-button lk-button--secondary lk-button--sm"
      @click="$emit('check')"
    >
      Сверить почту
    </button>
    <button
      v-if="state.phase === 'reconfirmed'"
      type="button"
      class="lk-button lk-button--secondary lk-button--sm"
      @click="$emit('save')"
    >
      Сохранить почту
    </button>
    <button
      v-if="restore"
      type="button"
      class="lk-button lk-button--secondary lk-button--sm"
      @click="$emit('check', true)"
    >
      Вернуть адрес
    </button>
  </div>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  state: { type: Object, default: null },
  note: { type: String, required: true },
})
defineEmits(['check', 'save'])

const check = computed(() => ['unknown', 'different'].includes(props.state?.phase))
const restore = computed(() => ['error', 'reconfirmed'].includes(props.state?.phase))
const messages = {
  draft: 'Сначала сохраните адрес почты.',
  saving: 'Сохраняем адрес почты…',
  checking: 'Сверяем адрес с системой…',
  error: 'Адрес не сохранён. Проверьте его и исправьте.',
  unknown: 'Не удалось подтвердить сохранение адреса. Сверьте почту с системой.',
  hidden: 'Адрес скрыт. Подтвердить изменение почты сейчас нельзя.',
  different: 'В системе сохранён другой адрес. Сверьте почту ещё раз.',
  reconfirmed: 'Адреса различаются. Сохраните свой или верните адрес из системы.',
}
const message = computed(() => props.state?.message || messages[props.state?.phase])
</script>

<style scoped>
.field-note {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.35;
  color: var(--text-muted);
}
.field-note strong {
  display: block;
  color: var(--text);
  font-weight: 600;
}
.mail-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
