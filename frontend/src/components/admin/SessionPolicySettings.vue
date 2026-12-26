<template>
  <section
    class="settings-section session-policy"
    :aria-busy="loading || saving"
  >
    <h3>Настройки сеанса</h3>
    <p class="hint">
      Изменения применятся при следующем входе пользователей.
    </p>

    <p
      v-if="loading"
      role="status"
    >
      Загрузка настроек…
    </p>
    <div
      v-else-if="!policy"
      class="actions"
    >
      <span
        class="problem"
        role="alert"
      >Не удалось загрузить настройки сеанса.</span>
      <button
        type="button"
        class="lk-button lk-button--ghost"
        @click="load"
      >
        Повторить
      </button>
    </div>

    <form
      v-else
      novalidate
      @submit.prevent="save"
    >
      <template
        v-for="field in fields"
        :key="field.key"
      >
        <h4 v-if="field.key === 'idle_minutes'">
          Общие устройства
        </h4>
        <div class="item">
          <div class="description">
            <label :for="field.key">{{ field.label }}</label>
            <p :id="field.key + '-hint'">
              {{ field.hint }}
            </p>
          </div>
          <div class="period">
            <input
              :id="field.key"
              v-model.number="policy[field.key]"
              class="lk-input"
              type="number"
              step="1"
              min="1"
              inputmode="numeric"
              required
              :aria-describedby="field.key + '-hint ' + field.key + '-unit'"
              :disabled="saving"
            >
            <span :id="field.key + '-unit'">{{ field.unit }}</span>
          </div>
        </div>
      </template>
      <div class="actions">
        <span
          v-if="!valid"
          class="problem"
          role="alert"
        >
          Введите целые числа больше нуля. Напоминание должно быть раньше окончания сеанса.
        </span>
        <span
          v-else
          aria-live="polite"
        >Выход через {{ idleTotal }} {{ minuteUnit }} бездействия</span>
        <button
          type="submit"
          class="lk-button lk-button--primary"
          :disabled="!valid || saving"
        >
          {{ saving ? 'Сохранение…' : 'Сохранить' }}
        </button>
      </div>
    </form>
  </section>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { apiRequest } from '@/api/client';
import { useDeletionsStore } from '@/stores/deletions';

const fields = [
  { key: 'session_hours', unit: 'ч', label: 'Срок сеанса', hint: 'С момента входа или ручного продления.' },
  { key: 'warning_minutes', unit: 'мин', label: 'Напомнить до выхода', hint: 'Сотрудник сможет продлить сеанс без пароля.' },
  { key: 'idle_minutes', unit: 'мин', label: 'Время бездействия', hint: 'Через этот срок появится вопрос «Вы ещё здесь?»' },
  { key: 'grace_minutes', unit: 'мин', label: 'Время на ответ', hint: 'Без ответа сеанс завершится.' },
];
const endpoint = '/settings/session-policy';
const notifications = useDeletionsStore();
const loading = ref(true);
const saving = ref(false);
const policy = ref(null);

function validPolicy(value) {
  return fields.every(({ key }) => Number.isSafeInteger(value?.[key]) && value[key] > 0)
    && value.warning_minutes < value.session_hours * 60
    // Same combined duration bound as the server (signed 64-bit nanoseconds).
    && value.session_hours * 60 + value.idle_minutes + value.grace_minutes <= 153722867;
}

const valid = computed(() => validPolicy(policy.value));
const idleTotal = computed(() => policy.value.idle_minutes + policy.value.grace_minutes);
const minuteUnit = computed(() => {
  const count = idleTotal.value;
  if (count % 100 >= 11 && count % 100 <= 14) return 'минут';
  if (count % 10 === 1) return 'минуту';
  return [2, 3, 4].includes(count % 10) ? 'минуты' : 'минут';
});

async function request(options) {
  const response = await apiRequest(endpoint, options);
  if (!response.ok) throw new Error('Не удалось получить настройки сеанса');
  // apiRequest уже разворачивает data. Сохраняем только поля политики.
  const value = await response.json();
  if (!validPolicy(value)) throw new Error('Некорректные настройки сеанса');
  return Object.fromEntries(fields.map(({ key }) => [key, value[key]]));
}

async function load() {
  loading.value = true;
  try {
    policy.value = await request({ method: 'GET' });
  } catch {
    policy.value = null;
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (!valid.value || saving.value) return;
  saving.value = true;
  try {
    policy.value = await request({ method: 'PUT', body: JSON.stringify(policy.value) });
    notifications.notify({ prefix: 'Настройки сеанса сохранены' });
  } catch {
    notifications.notify({ prefix: 'Не удалось сохранить настройки сеанса. Повторите попытку.', type: 'error' });
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.session-policy {
  container-type: inline-size;
  color: var(--text);
}

h3, h4, p { margin: 0; }
h3 { font-size: 20px; font-weight: 650; line-height: 1.35; }
h4 { padding-top: 18px; border-top: 1px solid var(--border); font-size: 16px; font-weight: 600; }
label { font-size: 14px; line-height: 1.5; font-weight: 600; }
p, .actions > span { color: var(--text-muted); font-size: 13px; line-height: 1.5; }
p { margin-top: 5px; }
.hint { margin-bottom: 5px; }

.item, .actions, .period {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.item { padding: 18px 0; }
.item + .item, .actions { border-top: 1px solid var(--border); }
.actions { padding-top: 17px; flex-wrap: wrap; }
.actions .problem { color: var(--danger-text); max-width: 380px; }
.actions button { margin-left: auto; white-space: nowrap; }

.period {
  width: 128px;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  gap: 4px;
  flex-shrink: 0;
}

.period:focus-within { border-color: var(--accent); }
.period input.lk-input {
  border: 0;
  background: transparent;
  min-width: 0;
  width: 100%;
  padding: 10px 0 10px 12px;
  color: var(--text);
  box-shadow: none;
}
.period span { font-size: 13px; color: var(--text-muted); padding-right: 13px; }

@media (max-width: 767.98px) {
  h3 { font-size: 18px; }
  .item { padding: 16px 0; }
  .actions { gap: 10px; }
  .actions button { padding: 8px 12px; font-size: 12px; }
  .actions > span { font-size: 12px; }
}

@container (max-width: 520px) {
  .item { display: grid; grid-template-columns: minmax(0, 1fr) 108px; gap: 6px 8px; }
  .description { display: contents; }
  .description p { grid-row: 2; grid-column: span 2; margin: 0; }
  .period { grid-row: 1; grid-column: 2; width: 108px; }
  label { line-height: 1.35; }
}

@container (max-width: 320px) {
  .actions > span { width: 100%; }
}
</style>
