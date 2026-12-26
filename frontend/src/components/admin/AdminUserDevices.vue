<template>
  <div class="tab-panel">
    <p
      v-if="loading"
      role="status"
    >
      Загрузка устройств…
    </p>
    <div
      v-else-if="failed"
      role="alert"
    >
      Не удалось загрузить устройства.
      <button
        type="button"
        class="lk-button lk-button--ghost"
        @click="load"
      >
        Повторить
      </button>
    </div>
    <DeviceList
      v-else
      :devices="devices"
      :admin-user-id="userId"
      @changed="load"
    />
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { listUserDevices } from '@/api/devices';
import DeviceList from '@/components/NotificationSettings/DeviceList.vue';

const props = defineProps({ userId: { type: Number, required: true } });
const devices = ref([]);
const loading = ref(true);
const failed = ref(false);

async function load() {
  loading.value = true;
  failed.value = false;
  try {
    devices.value = await listUserDevices(props.userId);
  } catch {
    failed.value = true;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
</script>
