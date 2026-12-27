<template>
  <BaseModal
    :show="!!challenge"
    theme="light"
    title="Код из письма"
    width="526px"
    radius="45px"
    content-class="mail-window"
    content-testid="login-code-modal"
    :sheet-swipe="false"
    @close="$emit('close')"
  >
    <template #header>
      <h2 class="mail-title">
        Код из письма
      </h2>
    </template>
    <form
      class="confirm"
      novalidate
      @submit.prevent="submit"
    >
      <div class="explain">
        Введите 6 цифр из письма<span class="for-address"> на адрес</span><br>
        <strong>{{ challenge?.masked_email }}</strong>
      </div>
      <label
        class="code-field"
        :class="{ invalid, expired }"
      >
        <input
          ref="digits"
          class="lk-input digits"
          type="text"
          inputmode="numeric"
          autocomplete="one-time-code"
          aria-label="Шестизначный код из письма"
          aria-describedby="mail-status"
          :aria-invalid="invalid"
          :disabled="expired || waiting"
          :value="code"
          maxlength="6"
          placeholder="000000"
          @input="updateCode($event.target)"
          @paste.prevent="paste"
        >
      </label>
      <div
        id="mail-status"
        role="status"
        :class="{ bad: invalid || expired || requestError }"
      >
        {{ message }}
      </div>
      <button
        type="submit"
        class="lk-button lk-button--primary confirm-btn"
        :disabled="waiting || (expired && seconds > 0)"
        :aria-busy="waiting"
      >
        {{ buttonLabel }}
      </button>
      <div class="opts">
        <span
          v-if="seconds > 0"
          role="timer"
        >{{ sendLimited ? 'Новое письмо' : 'Повтор' }} через {{ countdown }}</span>
        <button
          v-else-if="!expired && !waiting"
          type="button"
          class="link"
          @click="resend"
        >
          Отправить ещё раз
        </button>
        <button
          type="button"
          class="link"
          :aria-expanded="help"
          aria-controls="mail-help"
          @click="help = !help"
        >
          Письмо не пришло?
        </button>
      </div>
      <p
        v-show="help"
        id="mail-help"
      >
        Проверьте папку «Спам» и адрес выше. Если письма нет, запросите код ещё раз. Если адрес неверный, обратитесь в Бюро пропусков.
      </p>
    </form>
  </BaseModal>
</template>

<script>
import BaseModal from '@/components/ui/BaseModal.vue'

export default {
  name: 'LoginCodeModal',
  components: { BaseModal },
  props: {
    challenge: { type: Object, default: null },
    sendRetryUntil: { type: Number, default: 0 },
    waiting: Boolean,
    error: { type: String, default: '' },
  },
  emits: ['submit', 'close'],
  data() {
    return {
      code: '',
      help: false,
      resending: false,
      requestError: '',
      phase: '',
      seconds: 0,
      expiresAt: 0,
      resendAt: 0,
      timer: null,
    }
  },
  computed: {
    expired() {
      return this.phase === 'expired' || this.phase === 'locked'
    },
    invalid() {
      return this.phase === 'invalid' || this.phase === 'incomplete'
    },
    sendLimited() {
      return this.seconds > 0 && this.sendRetryUntil > this.resendAt
    },
    countdown() {
      return Math.floor(this.seconds / 60) + ':' + String(this.seconds % 60).padStart(2, '0')
    },
    buttonLabel() {
      if (this.waiting) return this.resending ? 'Отправляем…' : 'Проверяем…'
      return this.expired ? 'Получить новый код' : 'Подтвердить вход'
    },
    message() {
      if (this.requestError) return this.requestError
      if (this.phase === 'locked') return 'Попытки исчерпаны. Запросите новый код.'
      if (this.expired) return 'Срок действия кода истёк.'
      if (this.phase === 'invalid') return 'Неверный код. Повторите ввод.'
      if (this.phase === 'incomplete') return 'Введите все 6 цифр.'
      if (this.sendLimited) return 'Отправка пока недоступна. Введите код из письма.'
      if (this.phase === 'resent') return 'Отправили новый код'
      if (this.phase === 'cooldown') return 'Введите код из последнего письма.'
      return 'Код действует 5 минут'
    },
  },
  watch: {
    challenge: {
      immediate: true,
      handler(next, previous) {
        this.requestError = ''
        this.resending = false
        if (!next || next.challenge_id !== previous?.challenge_id || next.state === 'sent') {
          this.code = ''
          this.help = false
        }
        if (!next) {
          clearInterval(this.timer)
          return
        }

        this.phase = previous && next.state === 'sent' ? 'resent' : next.state
        const now = Date.now()
        this.expiresAt = now + next.expires_in * 1000
        this.resendAt = now + next.resend_after * 1000
        this.startTimer()
      },
    },
    waiting(active) {
      // Ответ может прийти до снятия блокировки поля в родительской форме.
      if (active || !this.challenge || !(this.invalid || this.phase === 'resent')) return
      this.$nextTick(() => {
        this.$refs.digits?.focus()
        if (this.invalid) this.$refs.digits?.select()
      })
    },
    sendRetryUntil(until) {
      // 429 может прийти уже после истечения кода и остановки таймера.
      if (until && this.challenge) this.startTimer()
    },
    error(message) {
      this.requestError = message
    },
  },
  mounted() {
    document.addEventListener('visibilitychange', this.tick)
  },
  beforeUnmount() {
    clearInterval(this.timer)
    document.removeEventListener('visibilitychange', this.tick)
  },
  methods: {
    startTimer() {
      clearInterval(this.timer)
      this.tick()
      if (!this.expired || this.seconds > 0) this.timer = setInterval(this.tick, 1000)
    },
    // Фоновая вкладка может пропустить тики. Обе границы считаем от ответа сервера.
    tick() {
      if (!this.challenge) return
      const now = Date.now()
      const resendAt = Math.max(this.resendAt, this.sendRetryUntil)
      this.seconds = Math.max(0, Math.ceil((resendAt - now) / 1000))
      if (now >= this.expiresAt && !this.expired) {
        this.phase = 'expired'
        this.requestError = ''
      }
      if (this.expired) {
        this.code = ''
        if (!this.seconds) clearInterval(this.timer)
      }
    },
    updateCode(field, value = field.value, caret = field.selectionStart) {
      if (this.waiting || this.expired) return
      this.code = value.replace(/\D/g, '').slice(0, 6)
      const position = Math.min(value.slice(0, caret).replace(/\D/g, '').length, 6)
      field.value = this.code
      field.setSelectionRange(position, position)
      this.requestError = ''
      this.phase = ''
    },
    paste(event) {
      const field = event.target
      const digits = event.clipboardData?.getData('text/plain').replace(/\D/g, '')
      if (!digits) return
      const start = field.selectionStart
      const value = digits.length >= 6 ? digits : this.code.slice(0, start) + digits + this.code.slice(field.selectionEnd)
      this.updateCode(field, value, start + digits.length)
    },
    submit() {
      if (!this.challenge || this.waiting) return
      if (this.expired) return this.resend()
      this.tick()
      // Истечение в момент подтверждения не должно само отправить новое письмо.
      if (this.expired) return
      if (this.code.length !== 6) {
        this.phase = 'incomplete'
        this.requestError = ''
        this.$refs.digits.focus()
        return
      }
      this.resending = false
      this.$emit('submit', { code: this.code })
    },
    resend() {
      this.tick()
      if (!this.challenge || this.waiting || this.seconds > 0) return
      this.resending = true
      this.$emit('submit', { resend_code: true })
    },
  },
}
</script>

<style>
.base-modal-overlay:has(> .base-modal.mail-window) {
  align-items: center;
  padding: 0 14px;
}

.base-modal-overlay .base-modal.mail-window {
  width: 100% !important;
  min-width: 0 !important;
  max-width: 526px !important;
  margin: 0;
  border-radius: 45px;
}

.base-modal.mail-window .base-modal__header {
  padding: 34px 32px 0 42px;
  border: 0;
}

.base-modal.mail-window .base-modal__close {
  width: 42px;
  height: 42px;
  font-size: 30px;
}

@media (max-width: 540px) {
  .base-modal-overlay .base-modal.mail-window {
    border-radius: 34px;
  }

  .base-modal.mail-window .base-modal__header {
    padding: 21px 16px 0 26px;
  }

  .base-modal.mail-window .base-modal__close {
    font-size: 26px;
  }

}
</style>

<style scoped>
.mail-title {
  color: var(--text);
  font-size: 34px;
  font-weight: 850;
  letter-spacing: -.035em;
  line-height: 1.26;
}

.confirm {
  color: var(--text);
  padding: 13px 42px 32px;
}

.explain {
  color: var(--text-muted);
  font-size: 17px;
  font-weight: 500;
  line-height: 1.55;
}

.explain strong {
  color: var(--text);
  font-weight: 700;
  overflow-wrap: anywhere;
}

.code-field {
  display: block;
  position: relative;
  margin: 28px auto 0;
}

.code-field .digits {
  box-sizing: border-box;
  display: block;
  width: 100%;
  height: 76px;
  padding: 0 0 0 .43em;
  letter-spacing: .43em;
  font-size: 33px !important;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  text-align: center;
  background: var(--surface-2);
  color: var(--text);
  border-radius: 80px;
}

.digits::placeholder {
  color: var(--text-muted);
  opacity: .37;
  font-weight: 600;
}

.invalid .digits {
  border-color: var(--danger,#ce3d51);
}

#mail-status {
  font-size: 15px;
  font-weight: 500;
  line-height: 1.5;
  margin: 12px 0 26px;
  color: var(--text-muted);
  text-align: center;
}

#mail-status.bad {
  color: #bb273d;
}

.confirm .confirm-btn {
  height: 60px;
  width: 100%;
  border-radius: 50px;
  justify-content: center;
  font-size: 19px;
  font-weight: 750;
  gap: 12px;
}

.opts {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 4px 10px;
  flex-wrap: wrap;
  margin-top: 18px;
  font-size: 15px;
  color: var(--text-muted);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.link {
  color: var(--accent-text);
  cursor: pointer;
  border: none;
  background: none;
  min-height: 38px;
  font-size: inherit;
  font-weight: 650;
  padding: 0;
}

.link:hover,.link[aria-expanded=true] {
  text-decoration: underline;
  text-underline-offset: 3px;
}

#mail-help {
  color: var(--text);
  line-height: 1.55;
  border-top: 1px solid var(--border);
  padding-top: 12px;
  margin-top: 6px;
  font-size: 13px;
}

@media (max-width: 540px) {
  .mail-title {
    font-size: 26px;
    font-weight: 800;
  }

  .confirm {
    padding: 9px 26px 21px;
  }

  .explain {
    font-size: 15px;
  }

  .for-address {
    display: none;
  }

  .code-field {
    margin-top: 23px;
  }

  .code-field .digits {
    height: 64px;
    font-size: 27px !important;
  }

  .opts {
    font-size: 13px;
    margin-top: 12px;
    gap: 6px;
  }

  .confirm .confirm-btn {
    font-size: 17px;
    height: 54px;
    gap: 9px;
  }

  #mail-status {
    font-size: 13px;
    margin-bottom: 22px;
  }

}

@media (max-width: 372px) {
  .mail-title {
    font-size: 22px;
  }

  .explain {
    font-size: 14px;
  }

  .opts {
    flex-direction: column;
    justify-content: center;
    gap: 0;
    margin-top: 15px;
  }

  .link {
    min-height: 36px;
  }

  .code-field .digits {
    font-size: 24px !important;
  }

  .confirm .confirm-btn {
    font-size: 15px;
    gap: 6px;
  }

  #mail-status {
    font-size: 12px;
    margin-bottom: 16px;
  }

  .confirm {
    padding-bottom: 14px;
  }

}

@media (max-height: 500px) {
  .code-field {
    margin-top: 12px;
  }

  .code-field .digits {
    height: 48px;
  }

  .confirm .confirm-btn {
    height: 44px;
  }

  .confirm {
    padding-top: 2px;
    padding-bottom: 10px;
  }

  #mail-status {
    margin: 4px 0 8px;
  }

  .opts {
    margin-top: 7px;
  }

}
</style>
