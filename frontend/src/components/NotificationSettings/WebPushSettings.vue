<template>
  <section
    class="lk-card webpush"
    data-testid="webpush-block"
  >
    <header class="webpush__header">
      <h2 class="webpush__title">
        Push-уведомления
      </h2>
    </header>
    <p
      class="webpush__hint"
      data-testid="webpush-delivery-note"
    >
      Сообщают о новых заявках, решениях и сообщениях, даже если вкладка сайта закрыта.
      На компьютере оставьте браузер запущенным.
    </p>
    <!-- Состояния перечислены явно (не каскад v-else) - у каждого свой текст
         и своя причина, почему кнопка недоступна. iOS-подсказка приоритетнее
         фактической поддержки API: Safari формально может отдавать
         Notification/PushManager вне режима "Домой", но subscribe() там
         откажет - лучше объяснить заранее, чем ловить пойманную ошибку. -->
    <!-- Сторонний браузер на iOS проверяется ПЕРВЫМ: подсказка про экран «Домой»
         ему бесполезна, ярлык оттуда push не получает. Текст намеренно не требует
         «перейти на Safari»: Safari нужен ОДИН раз, чтобы поставить иконку, дальше
         бюро открывается отдельным приложением, и повседневный браузер человека это
         никак не задевает. Первая формулировка читалась как «пересядь на Safari» и
         справедливо вызвала возражение (#974). -->
    <p
      v-if="auth.isImpersonating"
      role="status"
    >
      Управление устройствами доступно только владельцу учётной записи.
    </p>
    <p
      v-else-if="loading && !devices.length && !delivery"
      role="status"
    >
      Загрузка устройств…
    </p>
    <div
      v-else-if="iosNeedsSafariBrowser"
      class="webpush__state webpush__state--info"
      data-testid="webpush-ios-safari-hint"
    >
      <p>
        На iOS (iPhone и iPad) уведомления получает не сайт в браузере, а отдельное
        приложение с экрана «Домой». Установить его умеет только Safari - так решила
        Apple, и это одинаково для всех сайтов.
      </p>
      <p class="webpush__hint">
        Менять браузер не нужно: Safari понадобится один раз, для установки. Дальше
        бюро пропусков открывается со своей иконки, а вы продолжаете пользоваться
        привычным браузером.
      </p>
      <ol class="webpush__steps">
        <li>
          Скопируйте адрес и откройте его в Safari:
          <button
            class="webpush__copy"
            type="button"
            data-testid="webpush-copy-url"
            @click="copySiteUrl"
          >
            {{ siteUrl }}
          </button>
        </li>
        <li>Нажмите «Поделиться» в нижней панели Safari.</li>
        <li>Выберите «На экран Домой».</li>
        <li>Откройте бюро пропусков с появившейся иконки и включите уведомления здесь.</li>
      </ol>
    </div>

    <div
      v-else-if="iosNeedsInstall"
      class="webpush__state webpush__state--info"
      data-testid="webpush-ios-hint"
    >
      <p>
        На iOS (iPhone и iPad) push работает только для сайта, добавленного на
        экран «Домой» - в обычной вкладке Safari включить уведомления нельзя.
      </p>
      <ol class="webpush__steps">
        <li>Нажмите «Поделиться» в нижней панели Safari.</li>
        <li>Выберите «На экран Домой».</li>
        <li>Откройте бюро пропусков с появившейся иконки.</li>
        <li>Включите уведомления уже в открывшемся приложении - здесь.</li>
      </ol>
    </div>

    <p
      v-else-if="!supported"
      class="webpush__state"
      data-testid="webpush-unsupported"
    >
      Этот браузер не поддерживает push-уведомления.
    </p>

    <div
      v-else-if="delivery"
      class="webpush__row delivery"
      :data-testid="delivery === 'disabled' ? 'webpush-not-configured' : 'webpush-delivery'"
    >
      <div role="status">
        <strong>Уведомления в этом браузере</strong>
        <p class="webpush__hint">
          {{ deliveryHint }}
        </p>
      </div>
      <button
        v-if="delivery !== 'disabled'"
        class="lk-button lk-button--secondary"
        type="button"
        data-testid="webpush-retry"
        :disabled="locked || delivery === 'checking'"
        @click="retryDelivery"
      >
        {{ delivery === 'checking' ? 'Проверка…' : 'Повторить' }}
      </button>
    </div>

    <template v-else>
      <div
        v-if="permission === 'denied'"
        class="webpush__state webpush__state--warning"
        data-testid="webpush-denied"
      >
        <p>
          Уведомления запрещены в настройках браузера - включить их отсюда нельзя.
        </p>
        <p class="webpush__hint">
          Снять запрет можно через значок замка (или "i") рядом с адресом сайта -
          там есть настройка разрешений для уведомлений.
        </p>
      </div>

      <div
        v-else-if="currentDevice"
        class="webpush__row"
        :data-testid="enabledOnDevice ? 'webpush-enabled' : 'webpush-default'"
      >
        <div>
          <strong>Уведомления в этом браузере</strong>
          <p class="webpush__hint">
            {{ enabledOnDevice ? currentDevice.label : currentDevice.push_enabled ? 'Доставка приостановлена. Включите уведомления заново.' : 'Уведомления в этом браузере отключены.' }}
          </p>
        </div>
        <ToggleSwitch
          :key="String(locked) + enabledOnDevice"
          :model-value="enabledOnDevice"
          input-label="Получать уведомления"
          :data-testid="enabledOnDevice ? 'webpush-disable' : 'webpush-enable'"
          :disabled="locked"
          @update:model-value="value => value ? enable() : disable()"
        />
      </div>
    </template>
    <template v-if="!auth.isImpersonating">
      <div
        v-if="currentDevice"
        class="webpush__row"
      >
        <div>
          <strong>Личное устройство</strong>
          <p class="webpush__hint">
            {{ modeHint }}
          </p>
        </div>
        <ToggleSwitch
          :key="'mode' + locked"
          :model-value="currentDevice.is_personal"
          input-label="Личное устройство"
          :disabled="locked"
          @update:model-value="value => changeMode(value, false)"
        />
      </div>
      <div
        v-if="currentDevice?.is_personal"
        class="webpush__row"
      >
        <div>
          <strong>Подробности после выхода</strong>
          <p class="webpush__hint">
            На заблокированном экране могут быть видны организация и номер заявки.
          </p>
        </div>
        <ToggleSwitch
          :key="'details' + locked"
          :model-value="currentDevice.show_details_after_logout"
          input-label="Подробности после выхода"
          :disabled="locked"
          @update:model-value="value => changeMode(true, value)"
        />
      </div>
      <div
        v-if="!currentDevice && !loading && !delivery"
        class="webpush__row"
      >
        <span>Не удалось определить текущее устройство.</span>
        <button
          type="button"
          class="lk-button lk-button--ghost"
          @click="refresh"
        >
          Повторить
        </button>
      </div>
      <DeviceList
        v-if="devices.length"
        :devices="deviceRows"
        :disable-current="disable"
      />
    </template>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue';
import { useAuthStore } from '@/stores/auth';
import { updateCurrentDevice } from '@/api/devices';
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue';
import DeviceList from './DeviceList.vue';
import { useWebPush } from '@/composables/useWebPush';
import { useDeletionsStore } from '@/stores/deletions';
const auth = useAuthStore();

const siteUrl = computed(() => window.location.origin);
const deletions = useDeletionsStore();

/**
 * Адрес нужно перенести в Safari руками - на iOS страница не может открыть ссылку в
 * другом браузере. Копирование через буфер снимает ручной ввод; отказ буфера не тупик,
 * адрес виден на самой кнопке и его можно выделить.
 */
async function copySiteUrl() {
  try {
    await navigator.clipboard.writeText(siteUrl.value);
    deletions.notify({ bold: 'Адрес скопирован', suffix: ' - вставьте его в Safari' });
  } catch {
    deletions.notify({
      bold: 'Скопировать не вышло',
      suffix: ' - наберите адрес в Safari вручную',
      type: 'warning',
    });
  }
}

const {
  supported,
  iosNeedsInstall,
  iosNeedsSafariBrowser,
  permission,
  delivery,
  retryDelivery,
  listFailed,
  devices,
  currentDevice,
  loading,
  refresh,
  busy,
  enabledOnDevice,
  enable,
  disable,
} = useWebPush();

const saving = ref(false);
const locked = computed(() => saving.value || busy.value || loading.value);
const deliveryHint = computed(() => ({
  paused: 'Не удалось подтвердить доставку. Настройка сохранена.',
  unknown: 'Не удалось проверить настройки уведомлений.',
  disabled: 'Уведомления отключены на сервере. Обратитесь к администратору.',
  checking: 'Проверяем, можно ли получать уведомления.',
})[delivery.value]);
const modeHint = computed(() => {
  if (!currentDevice.value?.is_personal) {
    return 'После выхода уведомления приостановятся. Включите, если устройством пользуетесь только вы.';
  }
  if (delivery.value) return 'Проверка присутствия отключена.';
  return enabledOnDevice.value
    ? 'После выхода уведомления приходят до 90 дней с последнего входа. Проверка присутствия отключена.'
    : 'Проверка присутствия отключена. Для доставки после выхода включите уведомления в этом браузере.';
});
const deviceRows = computed(() => devices.value.map(row => {
  if (listFailed.value) return { ...row, push_active: false, deliveryState: 'unknown' };
  if (delivery.value === 'disabled') return { ...row, push_active: false };
  return row.current ? { ...row, push_active: enabledOnDevice.value, deliveryState: delivery.value } : row;
}));

async function changeMode(personal, details) {
  if (!currentDevice.value || locked.value || auth.isImpersonating) return;
  saving.value = true;
  try {
    // API оповещает об изменении все вкладки, включая текущую.
    await updateCurrentDevice({ is_personal: personal, show_details_after_logout: personal && details });
  } catch {
    deletions.notify({ prefix: 'Не удалось сохранить настройки устройства. Повторите попытку.', type: 'error' });
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.webpush {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.webpush__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.webpush__title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  color: var(--text);
}

.webpush__hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.4;
}

/* Адрес кнопкой, а не простым текстом: по нему нажимают, чтобы забрать в буфер, и
   сам адрес при этом остаётся читаемым - если буфер откажет, его можно набрать. */
.webpush__copy {
  display: inline-block;
  margin-top: 4px;
  padding: 4px 10px;
  border: 1px solid var(--border-color, #d8d9e3);
  border-radius: var(--radius-md, 15px);
  background: transparent;
  color: var(--color-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  word-break: break-all;
  text-align: left;
  transition: background-color 150ms ease;
}

.webpush__copy:hover {
  background: var(--color-primary-tint, rgba(79, 91, 223, 0.08));
}

.webpush__state {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--text-muted);
}

.webpush__state--info {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.webpush__state--info > p {
  margin: 0;
}

.webpush__steps {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--color-text);
}

.webpush__steps li {
  padding-left: 2px;
}

.webpush__state--warning {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--color-text);
}

.webpush__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 12px 0;
  overflow-wrap: anywhere;
}
.webpush__row + .webpush__row { border-top: 1px solid var(--border); padding-top: 18px; }
.webpush__row strong { font-size: 14px; font-weight: 600; }
.webpush__row .webpush__hint { margin-top: 6px; font-size: 13px; line-height: 1.5; }
.webpush__row .toggle-switch { flex-shrink: 0; }
@media (max-width: 767.98px) {
  .webpush__title { font-size: 18px; }
  .webpush__row { gap: 10px; }
}
.delivery { container-type: inline-size; flex-wrap: wrap; }
.delivery > div { flex: 1 1 270px; }
.delivery > button { flex-shrink: 0; }
@container (max-width: 400px) {
  .delivery > button { padding: 8px 14px; }
}
</style>
