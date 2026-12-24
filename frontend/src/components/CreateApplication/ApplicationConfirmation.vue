<template>
  <div>
    <ApplicationDataNotice
      v-if="document"
      :model-value="Boolean(modelValue)"
      :label="label"
      :test-id="testId"
      :revision="document"
      :modal-z-index="modalZIndex"
      required
      @update:model-value="confirm"
    />
    <div v-if="failed">
      Не удалось загрузить документ.
      <button type="button" class="lk-button lk-button--ghost" @click="load">Повторить</button>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import ApplicationDataNotice from './ApplicationDataNotice.vue';
import { getConsentGate } from '@/api/pdConsent';
import { sanitizeHtml, stripHtml } from '@/utils/sanitize';

const props = defineProps({
  modelValue: { type: Object, default: null },
  label: { type: String, required: true },
  testId: { type: String, required: true },
  modalZIndex: { type: Number, default: 1000 },
});
const emit = defineEmits(['update:modelValue']);
const document = ref(null);
const failed = ref(false);

async function load() {
  failed.value = false;
  document.value = null;
  try {
    const gate = await getConsentGate();
    const current = gate?.policy ?? { version: gate?.version, hash: gate?.hash, text: gate?.text };
    if (!current.hash || (gate?.policy && !current.publication_id)
      || !stripHtml(sanitizeHtml(current.text || '')).trim()) {
      failed.value = true;
      return;
    }
    document.value = current;
    if (props.modelValue && (props.modelValue.version !== current.version
      || props.modelValue.hash !== current.hash || props.modelValue.publication_id !== current.publication_id)) {
      emit('update:modelValue', null);
    }
  } catch {
    failed.value = true;
  }
}

function confirm(checked) {
  const { version, hash, publication_id } = document.value;
  const revision = publication_id ? { publication_id, version, hash } : { version, hash };
  emit('update:modelValue', checked ? revision : null);
}

onMounted(load);
</script>
