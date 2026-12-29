<template>
  <section class="device-list">
    <div class="line heading">
      <h3>{{ adminUserId ? 'Устройства пользователя' : 'Мои устройства' }} <span class="count">{{ devices.length }}</span></h3>
      <span
        v-if="!adminUserId"
        class="legend"
      >Уведомления</span>
    </div>
    <p v-if="!devices.length">
      Нет подключённых устройств.
    </p>
    <div class="webpush__devices">
      <button
        v-for="row in devices"
        :key="row.id"
        type="button"
        class="line webpush__device"
        :disabled="busy"
        @click="open(row)"
      >
        <svg
          aria-hidden="true"
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        >
          <path d="M19 8V4H2V17H13 M10 17V20 M6 20H13" />
          <rect
            x="15"
            y="10"
            width="7"
            height="11"
            rx="1"
          />
          <path d="M18 19H19" />
        </svg>
        <span class="info">
          <strong>{{ name(row) }}</strong>
          <span>{{ row.is_personal ? 'Личное' : 'Общее' }} · {{ row.session_active ? 'Сеанс активен' : 'Сеанс завершён' }}</span>
          <span
            v-if="row.current"
            class="here"
          >Это устройство</span>
          <span
            v-if="row.last_login_at"
            class="login"
          >
            <span class="full-label">Последний вход</span><span class="short-label">Вход</span>
            <time :datetime="row.last_login_at">{{ formatDateTime(row.last_login_at) }}</time>
          </span>
        </span>
        <span
          v-if="!adminUserId"
          class="badge"
          :class="{ active: row.push_active && row.push_enabled }"
        >
          {{ pushState(row) }}
        </span>
        <span
          v-else
          class="revoke"
        >Отозвать доступ</span>
        <span
          v-if="!adminUserId"
          aria-hidden="true"
          class="arrow"
        >›</span>
      </button>
    </div>
    <div
      v-if="!adminUserId && others.length"
      class="others"
    >
      <button
        class="lk-button lk-button--ghost"
        type="button"
        :disabled="busy"
        @click="endOthers"
      >
        Завершить остальные сеансы
      </button>
    </div>

    <BaseModal
      v-if="selected && !action"
      :show="true"
      title="Настройки устройства"
      width="470px"
      :closable="!busy"
      :close-on-overlay="!busy"
      @close="close"
    >
      <div class="editor">
        <label for="device-name">Название устройства</label>
        <input
          id="device-name"
          v-model="alias"
          class="lk-input"
          maxlength="64"
          :disabled="busy"
          @keydown.enter.prevent="rename"
        >
        <p>{{ selected.is_personal ? 'Личное устройство' : 'Общее устройство' }}</p>
        <div class="line option">
          <div>
            <strong>Push-уведомления</strong>
            <p>{{ selected.push_enabled ? 'Можно отключить для этого устройства.' : 'Включить можно в самом браузере.' }}</p>
          </div>
          <ToggleSwitch
            :key="selected.id"
            :model-value="selected.push_enabled"
            input-label="Отключить уведомления"
            :disabled="busy || !selected.push_enabled"
            @update:model-value="action = 'disable-push'"
          />
        </div>
        <div class="line option end-session">
          <div>
            <strong>{{ selected.session_active ? 'Сеанс активен' : 'Сеанс завершён' }}</strong>
            <p v-if="selected.session_active">
              После завершения потребуется войти заново.
            </p>
          </div>
          <button
            v-if="selected.session_active"
            class="lk-button lk-button--ghost"
            type="button"
            :disabled="busy"
            @click="action = 'end-session'"
          >
            Завершить сеанс
          </button>
        </div>
        <button
          class="line option revoke"
          type="button"
          :disabled="busy"
          @click="action = 'revoke'"
        >
          <AppIcon
            name="trashcan"
            :size="16"
          /> Удалить устройство
        </button>
      </div>
      <template #actions>
        <button
          class="lk-button lk-button--ghost"
          type="button"
          :disabled="busy"
          @click="close"
        >
          Закрыть
        </button>
        <button
          class="lk-button lk-button--primary"
          type="button"
          :disabled="!canRename"
          @click="rename"
        >
          Сохранить
        </button>
      </template>
    </BaseModal>
    <BaseModal
      v-if="action && (selected || action === 'others')"
      :show="true"
      :title="titles[action]"
      :z-index="1002"
      width="470px"
      :closable="!busy"
      :close-on-overlay="!busy"
      @close="cancel"
    >
      <p class="question">
        <strong v-if="selected">{{ name(selected) }}. </strong>
        {{ description }}
      </p>
      <template #actions>
        <button
          type="button"
          class="lk-button lk-button--ghost"
          :disabled="busy"
          @click="cancel"
        >
          Отмена
        </button>
        <button
          type="button"
          class="lk-button"
          :class="action === 'revoke' ? 'lk-button--danger' : 'lk-button--primary'"
          :disabled="busy"
          data-testid="device-confirm"
          @click="confirm"
        >
          {{ busy ? 'Выполняется…' : confirmLabel }}
        </button>
      </template>
    </BaseModal>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { deviceAction, renameDevice, revokeUserDevice } from '@/api/devices';
import { useDeletionsStore } from '@/stores/deletions';
import { beginLogout, invalidateTab, sessionStamp } from '@/utils/sessionSync';
import { closePushNotifications } from '@/utils/webPushSubscription';
import { formatDateTime } from '@/utils/datetime';
import AppIcon from '@/components/icons/AppIcon.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue';

const props = defineProps({
  devices: { type: Array, required: true },
  adminUserId: { type: Number, default: null },
  disableCurrent: { type: Function, default: null },
});
const emit = defineEmits(['changed']);
const notifications = useDeletionsStore();
const busy = ref(false);
const selectedId = ref(null);
const selected = computed(() => props.devices.find(d => d.id === selectedId.value));
const action = ref('');
const alias = ref('');
const name = row => row.label || 'Устройство';
const pushState = row => {
  if (!row.push_enabled) return 'Выключены';
  if (row.deliveryState === 'checking') return 'Проверка';
  if (row.deliveryState === 'unknown') return 'Нет данных';
  return row.push_active ? 'Включены' : 'На паузе';
};
const others = computed(() => props.devices.filter(d => !d.current && d.session_active));
const targets = ref([]);
const canRename = computed(() => !busy.value && !!alias.value.trim() && alias.value.trim() !== selected.value?.label);
const titles = {
  'disable-push': 'Отключить уведомления?',
  'end-session': 'Завершить сеанс?',
  others: 'Завершить остальные сеансы?',
  revoke: props.adminUserId ? 'Отозвать доступ устройства?' : 'Удалить устройство?',
};
const confirmLabel = computed(() => {
  if (action.value === 'revoke') return props.adminUserId ? 'Отозвать' : 'Удалить';
  return action.value === 'disable-push' ? 'Отключить' : 'Завершить';
});
const description = computed(() => {
  if (action.value === 'revoke') return 'Входы на устройстве завершатся. Доверие и доставка уведомлений для этой учётной записи будут отключены.';
  if (action.value === 'disable-push') return 'Настройки других устройств сохранятся.';
  if (action.value === 'others') return 'На остальных устройствах потребуется войти заново. На личных устройствах уведомления могут продолжить приходить.';
  return selected.value?.is_personal && selected.value.push_enabled
    ? 'Уведомления на личном устройстве могут продолжить приходить. При утере удалите устройство.'
    : 'Для продолжения работы потребуется войти заново.';
});

function open(row) {
  alias.value = row.label || '';
  selectedId.value = row.id;
  action.value = props.adminUserId ? 'revoke' : '';
}
function endOthers() {
  targets.value = others.value.map(row => row.id);
  action.value = 'others';
}
function close() {
  if (busy.value) return;
  selectedId.value = null;
  action.value = '';
}
function cancel() {
  if (busy.value) return;
  if (props.adminUserId) close();
  else action.value = '';
}
watch(selected, row => {
  if (!row && !busy.value && action.value !== 'others') close();
});

async function rename() {
  if (!selected.value || !canRename.value || props.adminUserId) return;
  busy.value = true;
  try {
    await renameDevice(selected.value.id, alias.value.trim());
    notifications.notify({ prefix: 'Название устройства сохранено' });
    selectedId.value = null;
  } catch {
    notifications.notify({ prefix: 'Не удалось сохранить название устройства', type: 'error' });
  } finally {
    busy.value = false;
  }
}

async function confirm() {
  if (busy.value) return;
  const row = selected.value;
  const operation = action.value;
  const stamp = sessionStamp();
  const current = () => stamp === sessionStamp();
  busy.value = true;
  try {
    if (props.adminUserId) {
      await revokeUserDevice(props.adminUserId, row.id);
      emit('changed');
    } else if (operation === 'others') {
      // Не включаем в подтверждённый список устройства, появившиеся позже.
      const ids = others.value.map(d => d.id).filter(id => targets.value.includes(id));
      let failures = 0;
      for (const id of ids) {
        if (!current()) return;
        try { await deviceAction(id, 'end-session'); } catch { failures++; }
      }
      if (failures) {
        notifications.notify({ prefix: 'Не удалось завершить сеансы на части устройств. Проверьте список.', type: 'error' });
        return;
      }
    } else if (row.current && operation === 'disable-push') {
      await props.disableCurrent();
      return;
    } else {
      await deviceAction(row.id, operation);
      if (row.current && current()) {
        beginLogout();
        invalidateTab();
        // Запрос уже завершил вход на сервере. Повторный /logout не нужен.
        const closedStamp = sessionStamp();
        void closePushNotifications(() => sessionStamp() === closedStamp).catch(() => {});
        return;
      }
    }
    if (current()) notifications.notify({ prefix: {
      revoke: props.adminUserId ? 'Доступ устройства отозван' : 'Устройство удалено',
      'disable-push': 'Уведомления отключены',
      'end-session': 'Сеанс завершён',
      others: 'Остальные сеансы завершены',
    }[operation] });
  } catch {
    if (current()) notifications.notify({ prefix: 'Не удалось выполнить действие. Обновите список устройств.', type: 'error' });
  } finally {
    busy.value = false;
    close();
  }
}
</script>

<style scoped>
.editor, .question { padding: 16px 20px; box-sizing: border-box; }
.device-list, .editor { min-width: 0; color: var(--text); overflow-wrap: anywhere; }
.device-list { container-type: inline-size; border-top: 1px solid var(--border); padding-top: 18px; }
.line { display: flex; align-items: center; gap: 14px; }
.heading { justify-content: space-between; gap: 6px; }
h3 { margin: 0; font-size: 16px; font-weight: 600; }
.count { display: inline-block; padding: 3px 9px; border-radius: 20px; font-size: 12px; background: var(--accent); color: white; }
.legend, p, .info { color: var(--text-muted); font-size: 12px; line-height: 1.5; }
.legend { margin-right: 28px; }
.webpush__device, button.revoke { width: 100%; padding: 13px 0; text-align: left; background: none; border: 0; font: inherit; cursor: pointer; }
.webpush__device { color: var(--text-muted); border-bottom: 1px solid var(--border); }
.webpush__device:hover { background: var(--surface-2); }
.info { display: grid; flex: 1; min-width: 0; }
strong, label, .revoke { font-size: 14px; font-weight: 600; }
.info strong { color: var(--text); margin-bottom: 4px; }
.here { color: var(--accent-text); }
.login { display: flex; flex-wrap: wrap; column-gap: 4px; }
.login time { white-space: nowrap; }
.short-label { display: none; }
.badge { padding: 3px 10px; white-space: nowrap; border-radius: 16px; background: var(--surface-2); font-size: 12px; }
.active { color: var(--success-text); background: var(--success-bg); }
.arrow { font-size: 21px; }
.others { display: flex; justify-content: flex-end; padding-top: 16px; }
.editor input { display: block; width: 100%; box-sizing: border-box; margin-top: 8px; }
.editor p { margin: 4px 0 0; }
.option, button.option { margin-top: 16px; padding: 16px 0 0; border-top: 1px solid var(--border); }
.option:not(.revoke) { justify-content: space-between; }
.option button { flex-shrink: 0; }
.revoke { color: var(--danger-text); }
.question { font-size: 14px; margin: 0; overflow-wrap: anywhere; color: var(--text); }
@container (max-width: 430px) {
  .line { gap: 8px; }
  .legend, svg, .full-label { display: none; }
  .short-label { display: inline; }
  .badge, .revoke { font-size: 11px; padding: 3px 6px; }
  .others button { max-width: 100%; font-size: 12px; padding-inline: 8px; }
}
@media (max-width: 460px) {
  .editor, .question { padding: 14px 16px; }
  .end-session { display: grid; gap: 10px; }
  .end-session button { justify-self: start; white-space: nowrap; }
  .option { flex-wrap: wrap; }
  .option > div { flex: 1 1 130px; }
  .revoke { max-width: 110px; }
  button.revoke { max-width: none; }
}
</style>
