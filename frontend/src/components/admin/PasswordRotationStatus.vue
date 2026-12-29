<template>
  <div
    class="rotation-status"
    data-testid="rotation-status"
    :aria-busy="!status && !error"
  >
    <template v-if="status">
      <p v-if="status.enabled">
        Ближайшая проверка: <b class="rotation-next">{{ nextRunText }}</b>
      </p>
      <p v-else>
        <b>Плановая проверка отключена.</b> Предупреждения о сроке пароля не отправляются.
      </p>
      <p>
        Паролей с истёкшим сроком: <b>{{ status.expired }}</b>.
        <span v-if="status.enabled">
          После проверки работник с истёкшим паролем сам задаёт новый при входе.
          Система не высылает его по почте.
        </span>
      </p>
      <p>
        Учётных записей с почтой: <b>{{ status.eligible }}</b>,
        без почты: <b>{{ status.without_email }}</b>.
        <span v-if="status.enabled && status.without_email > 0">
          Без адреса работник не получит предупреждение по почте.
        </span>
      </p>
      <p
        v-if="!status.mail_configured"
        class="rotation-warning"
      >
        Почта не настроена. Проверке сроков она не нужна, но предупреждения о скором
        истечении отправлять нечем, и обновить пароль всем работникам нельзя - новый
        пароль доставить некуда. Параметры SMTP задаются в файле параметров.
      </p>
      <slot />
    </template>
    <div
      v-else-if="error"
      class="rotation-failure"
    >
      <p
        class="error-message"
        role="alert"
      >
        {{ error }}
      </p>
      <button
        type="button"
        class="lk-button lk-button--ghost"
        @click="$emit('retry')"
      >
        Повторить загрузку
      </button>
    </div>
    <p
      v-else
      role="status"
    >
      Загружаем сведения о сроках паролей…
    </p>
  </div>
</template>

<script>
export default {
  name: 'PasswordRotationStatus',
  props: {
    status: { type: Object, default: null },
    nextRunText: { type: String, default: '' },
    error: { type: String, default: '' },
  },
  emits: ['retry'],
};
</script>

<style scoped>
.rotation-status {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
  font-size: 14px;
}

.rotation-status p {
  margin: 0;
}

.rotation-next {
  white-space: nowrap;
}

.rotation-warning {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--warning-bg);
  color: var(--warning-text);
}

.rotation-failure {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.error-message {
  color: var(--danger-text);
  font-size: 13px;
}
</style>
