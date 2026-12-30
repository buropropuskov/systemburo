import { ref, computed, onMounted, onUnmounted } from 'vue';
import { getWebPushStatus, subscribeWebPush } from '@/api/webPush';
import { listDevices, deviceAction, DEVICE_CHANGED, announceDeviceChange } from '@/api/devices';
import { useAuthStore } from '@/stores/auth';
import { sessionStamp, sessionIdentity, sessionBlocked } from '@/utils/sessionSync';
import { readPushDelivery, setPushDelivery } from '@/utils/pushDelivery';
import { browserPushCheck } from './useBrowserDevice';
import {
  isPushSupported, getCurrentSubscription, subscribeToPush, closePushNotifications,
} from '@/utils/webPushSubscription';
import { needsIosHomeScreenInstall, iosNeedsSafari } from '@/utils/webPushPlatform';
import { useDeletionsStore } from '@/stores/deletions';

/**
 * Состояние и действия блока Web Push в настройках уведомлений (#974).
 * Держит признак поддержки браузером, разрешение Notification, готовность
 * push на сервере (VAPID-ключ), список подписанных устройств пользователя и
 * локальную подписку этого устройства.
 *
 * @returns {object} реактивное состояние + `enable`/`disable`
 */
export function useWebPush() {
  const supported = ref(isPushSupported());
  const iosNeedsInstall = ref(needsIosHomeScreenInstall());
  // Сторонний браузер на iOS - тупик: подключить push оттуда нельзя, и
  // подсказка про экран «Домой» ему не поможет (#974).
  const iosNeedsSafariBrowser = ref(iosNeedsSafari());
  const permission = ref(supported.value && typeof Notification !== 'undefined' ? Notification.permission : 'default');
  const serverConfigured = ref(false);
  const vapidKey = ref(null);
  const devices = ref([]);
  const currentDevice = ref(null);
  const localSubscription = ref(false);
  const marker = ref(null);
  const listFailed = ref(false);
  const statusFailed = ref(false);
  const retrying = ref(false);
  const loading = ref(false);
  const busy = ref(false);
  const auth = useAuthStore();
  const stamp = sessionStamp();
  const owner = sessionIdentity(auth);
  let disposed = false;
  let revision = 0;
  let queuedReload = false;
  const current = () => !disposed && auth.token && !auth.isImpersonating && !auth.userPayload?.impersonated_by
    && !sessionBlocked() && stamp === sessionStamp() && owner === sessionIdentity(auth);

  // У профиля браузера подписка одна. Её наличие само по себе ничего не
  // говорит о настройке вошедшего сотрудника и текущем получателе.
  const deliveryProblem = computed(() => {
    if (!supported.value) return '';
    if (listFailed.value || statusFailed.value) return 'unknown';
    if (!serverConfigured.value) return 'disabled';
    const device = currentDevice.value;
    if (!device?.push_enabled || permission.value !== 'granted') return '';
    if (localSubscription.value === null) return 'unknown';
    // Когда подписки действительно нет, остаётся обычное ручное включение.
    if (!localSubscription.value || !device.push_active) return '';
    if (marker.value === null) return 'unknown';
    return marker.value ? '' : 'paused';
  });
  const delivery = computed(() => retrying.value ? 'checking' : deliveryProblem.value);
  const enabledOnDevice = computed(() => Boolean(!delivery.value && currentDevice.value?.push_enabled
    && currentDevice.value.push_active && permission.value === 'granted' && localSubscription.value));

  async function refresh() {
    if (!current()) return;
    const seq = ++revision;
    loading.value = true;
    try {
      if (supported.value) permission.value = Notification.permission;
      const [rows, status, sub, ready] = await Promise.all([
        listDevices(),
        supported.value ? getWebPushStatus().catch(() => null) : null,
        supported.value ? getCurrentSubscription().catch(() => undefined) : null,
        supported.value && navigator.serviceWorker ? readPushDelivery() : true,
      ]);
      if (!current() || seq !== revision) return;
      const device = rows.find(row => row.current) || null;
      if (currentDevice.value?.push_enabled && !device?.push_enabled) browserPushCheck(auth)?.cancel();
      currentDevice.value = device;
      listFailed.value = false;
      vapidKey.value = status?.public_key || null;
      serverConfigured.value = Boolean(status?.enabled) && Boolean(vapidKey.value);
      statusFailed.value = supported.value && status?.enabled !== false && !serverConfigured.value;
      devices.value = rows;
      localSubscription.value = sub === undefined ? null : Boolean(sub);
      marker.value = ready;
    } catch {
      if (!current() || seq !== revision) return;
      listFailed.value = true;
      if (!supported.value) useDeletionsStore().notify({
        prefix: 'Не удалось получить настройки уведомлений. Повторите попытку.', type: 'error',
      });
    } finally {
      if (seq === revision) loading.value = false;
    }
  }

  async function retryDelivery() {
    if (!current() || busy.value || retrying.value || loading.value) return;
    retrying.value = true;
    try {
      // Сначала проверим, не выключил ли владелец доставку с другого устройства.
      await refresh();
      if (!current() || busy.value || deliveryProblem.value !== 'paused') return;
      const seq = revision;
      await browserPushCheck(auth)?.check();
      if (!current() || seq !== revision || queuedReload) return;
      const ready = await readPushDelivery();
      if (current() && seq === revision) marker.value = ready;
    } finally {
      retrying.value = false;
      if (queuedReload) {
        queuedReload = false;
        if (!busy.value) await refresh();
      }
    }
  }

  async function change(enabled) {
    if (!current() || busy.value || !currentDevice.value) return false;
    if (enabled && (!supported.value || permission.value === 'denied')) return false;
    busy.value = true;
    browserPushCheck(auth)?.cancel();
    try {
      if (enabled) {
        permission.value = await Notification.requestPermission();
        if (!current() || permission.value !== 'granted') return false;
        if (!vapidKey.value) await refresh();
        if (!current() || !vapidKey.value) return false;
        const sub = await subscribeToPush(vapidKey.value);
        if (!current()) return false;
        const keys = sub.toJSON().keys || {};
        await subscribeWebPush({ endpoint: sub.endpoint, p256dh: keys.p256dh, auth: keys.auth });
        if (!current()) return false;
        const saved = await setPushDelivery(true, current);
        if (!current()) return false;
        browserPushCheck(auth)?.confirm(saved);
        if (!saved) {
          announceDeviceChange({ listOnly: true });
          await refresh();
          return false;
        }
        announceDeviceChange();
      } else {
        await deviceAction(currentDevice.value.id, 'disable-push');
        if (!current()) return false;
        browserPushCheck(auth)?.cancel();
        await setPushDelivery(false, current);
        await closePushNotifications(current);
      }
      await refresh();
      if (!current()) return false;
      useDeletionsStore().notify({ bold: 'Push-уведомления',
        suffix: enabled ? ' включены на этом устройстве' : ' отключены на этом устройстве' });
      return true;
    } catch {
      if (current()) useDeletionsStore().notify({
        prefix: enabled ? 'Не удалось включить push-уведомления' : 'Не удалось отключить push-уведомления',
        type: 'error',
      });
      return false;
    } finally {
      busy.value = false;
    }
  }

  function reload() {
    if (busy.value) return;
    // Пока проверка ждёт браузер, настройки могли изменить в другой вкладке.
    if (retrying.value) queuedReload = true;
    else void refresh();
  }
  function storage(event) { if (event.key === DEVICE_CHANGED) reload(); }
  onMounted(() => {
    window.addEventListener(DEVICE_CHANGED, reload);
    window.addEventListener('storage', storage);
    window.addEventListener('focus', reload);
    void refresh();
  });
  onUnmounted(() => {
    disposed = true;
    window.removeEventListener(DEVICE_CHANGED, reload);
    window.removeEventListener('storage', storage);
    window.removeEventListener('focus', reload);
  });

  return {
    supported, iosNeedsInstall, iosNeedsSafariBrowser, permission, serverConfigured, devices,
    loading, busy, currentDevice, enabledOnDevice, refresh, delivery, retryDelivery, listFailed,
    enable: () => change(true), disable: () => change(false),
  };
}
