import { ref, computed, onMounted, onUnmounted } from 'vue';
import { getWebPushStatus, subscribeWebPush } from '@/api/webPush';
import { listDevices, deviceAction, DEVICE_CHANGED, announceDeviceChange } from '@/api/devices';
import { useAuthStore } from '@/stores/auth';
import { sessionStamp, sessionIdentity, sessionBlocked } from '@/utils/sessionSync';
import { setPushDelivery } from '@/utils/pushDelivery';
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
  const loading = ref(false);
  const busy = ref(false);
  const auth = useAuthStore();
  const stamp = sessionStamp();
  const owner = sessionIdentity(auth);
  let disposed = false;
  let revision = 0;
  const current = () => !disposed && auth.token && !auth.isImpersonating && !auth.userPayload?.impersonated_by
    && !sessionBlocked() && stamp === sessionStamp() && owner === sessionIdentity(auth);

  // У профиля браузера подписка одна. Её наличие само по себе ничего не
  // говорит о настройке вошедшего сотрудника и текущем получателе.
  const enabledOnDevice = computed(() => Boolean(currentDevice.value?.push_enabled
    && currentDevice.value.push_active && permission.value === 'granted' && localSubscription.value));

  async function refresh() {
    if (!current()) return;
    const seq = ++revision;
    loading.value = true;
    try {
      if (supported.value) permission.value = Notification.permission;
      const [rows, status, sub] = await Promise.all([
        listDevices(),
        supported.value ? getWebPushStatus().catch(() => null) : null,
        supported.value ? getCurrentSubscription().catch(() => null) : null,
      ]);
      if (!current() || seq !== revision) return;
      currentDevice.value = rows.find(row => row.current) || null;
      vapidKey.value = status?.public_key || null;
      serverConfigured.value = Boolean(status?.enabled) && Boolean(vapidKey.value);
      devices.value = rows;
      localSubscription.value = Boolean(sub);
    } catch {
      if (current() && seq === revision) useDeletionsStore().notify({
        prefix: 'Не удалось получить настройки уведомлений. Повторите попытку.', type: 'error',
      });
    } finally {
      if (seq === revision) loading.value = false;
    }
  }

  async function change(enabled) {
    if (!current() || busy.value || !currentDevice.value) return false;
    if (enabled && (!supported.value || permission.value === 'denied')) return false;
    busy.value = true;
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
        if (!await setPushDelivery(true, current)) throw new Error();
        announceDeviceChange();
      } else {
        await deviceAction(currentDevice.value.id, 'disable-push');
        if (!current()) return false;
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

  function reload() { if (!busy.value) void refresh(); }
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
    loading, busy, currentDevice, enabledOnDevice, refresh,
    enable: () => change(true), disable: () => change(false),
  };
}
