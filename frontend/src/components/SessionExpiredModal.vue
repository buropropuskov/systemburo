<script setup>
import { computed } from 'vue';
import BaseModal from './ui/BaseModal.vue';

const props = defineProps({
  mode: { type: String, default: 'renew', validator: value => ['idle', 'renew'].includes(value) },
  timeRemaining: { type: Number, required: true },
  maxTime: { type: Number, default: 600 },
  busy: Boolean,
  error: { type: String, default: '' },
});
const emit = defineEmits(['logout', 'extend-session', 'confirm-presence']);
const idle = computed(() => props.mode === 'idle');
const title = computed(() => idle.value ? 'Вы ещё здесь?' : 'Ваш сеанс скоро закончится');
const full = computed(() => Math.max(1, Math.ceil(props.maxTime)));
const left = computed(() => Math.max(0, Math.ceil(props.timeRemaining)));
const fraction = computed(() => Math.min(1, left.value / full.value));
const label = computed(() => [Math.floor(left.value / 60), left.value % 60]
  .map(value => String(value).padStart(2, '0')).join(':'));
const progress = computed(() => ({
  transform: `scaleX(${fraction.value})`,
  background: fraction.value < 0.15 ? 'var(--danger)' : fraction.value < 0.33 ? 'var(--warning)' : 'var(--success)',
}));
</script>

<template>
  <BaseModal
    show
    appear
    :title="title"
    :closable="false"
    :close-on-overlay="false"
    :sheet-swipe="false"
    :z-index="25800"
    width="404px"
    radius="32px"
    content-testid="session-expired-modal"
    :content-class="idle ? 'session-countdown presence' : 'session-countdown'"
  >
    <div class="session-body">
      <div
        v-if="idle"
        class="exit-time"
      >
        Автоматический выход через <strong role="timer">{{ label }}</strong>
      </div>
      <template v-else>
        <div
          class="dial"
          :class="{ 'dial-long': label.length > 6, 'dial-extra': label.length > 8 }"
          role="timer"
        >
          {{ label }}
        </div>
        <div
          class="line-timer"
          role="progressbar"
          :aria-valuenow="Math.min(left, full)"
          :aria-valuemax="full"
          aria-label="Оставшееся время"
        >
          <i :style="progress" />
        </div>
        <p>Чтобы продолжить работу, продлите сеанс.</p>
      </template>
      <p
        v-if="error"
        role="alert"
      >
        {{ error }}
      </p>
    </div>
    <template
      v-if="idle"
      #header
    >
      <div class="presence-head">
        <svg
          class="presence-dial"
          viewBox="0 0 64 64"
          aria-hidden="true"
          fill="none"
          stroke-linecap="round"
        >
          <circle
            cx="32"
            cy="32"
            r="29"
            stroke="var(--border)"
            stroke-width="3"
          />
          <circle
            cx="32"
            cy="32"
            r="29"
            transform="rotate(-90 32 32)"
            pathLength="100"
            stroke-width="3"
            stroke="currentColor"
            :stroke-dasharray="`${fraction * 100} 100`"
          />
          <circle
            cx="32"
            cy="32"
            r="23"
            fill="var(--accent-tint)"
          />
          <g
            stroke="currentColor"
            stroke-width="2.15"
            stroke-linejoin="round"
          >
            <circle
              cx="29"
              cy="26.5"
              r="4.7"
            />
            <path d="M19.5 42v-1.6a5.7 5.7 0 0 1 5.7-5.7h7.6a5.7 5.7 0 0 1 5.7 5.7V42M37.5 28l2.8 2.8 5-5.6" />
          </g>
        </svg>
        <h3 class="base-modal__title">
          {{ title }}
        </h3>
      </div>
    </template>
    <template #actions>
      <button
        type="button"
        class="lk-button lk-button--secondary"
        :disabled="busy"
        @click="emit('logout')"
      >
        Выйти
      </button>
      <button
        type="button"
        class="lk-button lk-button--primary"
        :disabled="busy || !left"
        @click="idle ? emit('confirm-presence') : emit('extend-session')"
      >
        {{ idle ? 'Да, я здесь' : 'Продлить сеанс' }}
      </button>
    </template>
  </BaseModal>
</template>

<style>
/* У телепортированного окна слой оверлея и приоритет в стеке BaseModal должны совпадать. */
body .base-modal-overlay:has(> .session-countdown) {
  z-index: 25800;
  align-items: center;
}

body .base-modal-overlay .session-countdown.base-modal {
  padding: 28px 30px;
  background: var(--surface);
}

.base-modal.session-countdown .base-modal__header,
.base-modal.session-countdown .base-modal__actions {
  border: 0;
  justify-content: center;
  padding: 0;
}

.base-modal.session-countdown .base-modal__title {
  width: 100%;
  font-size: 17px;
  font-weight: 550;
  text-align: center;
  line-height: 1.35;
}

.base-modal.session-countdown .session-body {
  text-align: center;
  padding: 19px 0 23px;
}

.session-countdown .dial {
  font-size: 66px;
  line-height: 1.14;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -1px;
  padding: 8px 0;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 100px;
}

.session-countdown .line-timer {
  height: 5px;
  width: 50%;
  border-radius: 10px;
  overflow: hidden;
  background: var(--border);
  margin: 18px auto 13px;
}

.session-countdown .line-timer i {
  display: block;
  width: 100%;
  height: 100%;
  transform-origin: left;
  transition: transform 300ms ease-out;
}

.session-countdown .base-modal__body p {
  max-width: 285px;
  margin: auto;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.45;
  text-wrap: balance;
}

.session-countdown .base-modal__body p[role="alert"] {
  margin-top: 10px;
  color: var(--danger);
  overflow-wrap: anywhere;
}

.session-countdown .lk-button {
  height: 43px;
  min-width: 110px;
  font-size: 14px;
  white-space: nowrap;
}

.session-countdown .lk-button--primary { padding: 0 24px; }
.session-countdown .lk-button--secondary {
  background: var(--surface-2);
  color: var(--text);
  border-color: var(--border);
}

.session-countdown .presence-head {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  width: 100%;
}

.session-countdown .presence-dial {
  display: block;
  color: var(--accent-text);
  width: 64px;
  height: 64px;
}

.session-countdown .presence-dial circle[stroke="currentColor"] {
  transition: stroke-dasharray .3s ease-out;
}

.base-modal.session-countdown.presence .base-modal__title {
  font-size: 22px;
  font-weight: 650;
  line-height: 1.28;
}

.base-modal.session-countdown.presence .session-body { padding: 9px 0 24px; }

.session-countdown .exit-time {
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.5;
  text-align: center;
}

.session-countdown .exit-time strong {
  color: var(--text);
  font-weight: 600;
  display: inline-block;
  font-variant-numeric: tabular-nums;
  margin-left: 2px;
}

@media (max-width: 767.98px) {
  body .base-modal-overlay .session-countdown.base-modal {
    margin: 0 12px;
    min-width: 0 !important;
    max-width: 404px !important;
    border-radius: 30px;
    padding: 23px 18px;
  }
  .session-countdown .dial { font-size: 54px; }
  .session-countdown .lk-button { font-size: 13px; padding: 0 14px; min-width: 84px; }
  .base-modal.session-countdown .base-modal__title { font-size: 16px; }
}

@media (max-width: 420px) {
  .base-modal.session-countdown.presence .base-modal__title { font-size: 20px; }
  .session-countdown .presence-dial { width: 58px; height: 58px; }
  .session-countdown .exit-time { font-size: 13px; }
}

@media (max-width: 355px) {
  .session-countdown .lk-button { padding: 0 10px; }
  .session-countdown .dial { font-size: 48px; }
  .base-modal.session-countdown .base-modal__title { font-size: 15px; }
}

@media (max-width: 340px) {
  .session-countdown .exit-time { font-size: 12px; }
  .session-countdown .exit-time strong { margin-left: 0; }
}
.session-countdown .dial.dial-long { font-size: clamp(32px, 9vw, 48px); }
.session-countdown .dial.dial-extra { font-size: clamp(24px, 6vw, 32px); }
</style>
