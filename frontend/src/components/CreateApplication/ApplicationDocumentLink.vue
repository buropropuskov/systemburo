<template>
  <div class="application-document-link">
    <button
      v-if="title && isNarrow"
      type="button"
      class="document-trigger"
      :aria-expanded="expanded"
      @click="expanded = true"
    >
      {{ title }}
    </button>
    <a
      v-else-if="title"
      class="document-trigger"
      :href="revisionURL"
      target="_blank"
      rel="noopener noreferrer"
    >
      {{ title }}
    </a>
    <button
      v-else-if="failed"
      type="button"
      class="document-trigger"
      @click="load"
    >
      Повторить загрузку документа
    </button>
    <BaseModal
      v-if="title && isNarrow"
      :show="expanded"
      :title="title"
      width="720px"
      :z-index="modalZIndex"
      @close="expanded = false"
    >
      <article
        class="document-text"
        v-html="safeHtml"
      />
    </BaseModal>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import { useNarrowScreen } from '@/composables/useNarrowScreen';
import { getConsentGate } from '@/api/pdConsent';
import { formatDataProcessingHtml } from '@/utils/dataProcessingFormat';
import { stripHtml } from '@/utils/sanitize';

const props = defineProps({
  revision: { type: Object, default: null },
  loadCurrent: { type: Boolean, default: false },
  modalZIndex: { type: Number, default: 1000 },
});
const { isNarrow } = useNarrowScreen();
const current = ref(null);
const failed = ref(false);
const expanded = ref(false);
const documentRevision = computed(() => props.revision ?? current.value);
const safeHtml = computed(() => formatDataProcessingHtml(documentRevision.value?.text || ''));
const title = computed(() => {
  const revision = documentRevision.value;
  if (!revision?.hash || !stripHtml(safeHtml.value).trim()) return '';
  const label = revision.publication_id ? 'Политика обработки персональных данных' : 'Обработка персональных данных';
  return `${label} · редакция № ${revision.version}`;
});
const revisionURL = computed(() => {
  if (!title.value) return '';
  const { version, hash, publication_id } = documentRevision.value;
  const fragment = new URLSearchParams({ revision: version, hash });
  if (publication_id) {
    fragment.set('publication_id', publication_id);
    return `/data-processing?document=policy#${fragment}`;
  }
  return `/data-processing#${fragment}`;
});

async function load() {
  failed.value = false;
  try {
    const gate = await getConsentGate();
    current.value = gate?.policy ?? { version: gate?.version, hash: gate?.hash, text: gate?.text };
    if (gate?.policy && !gate.policy.publication_id) current.value = null;
    failed.value = !title.value;
  } catch {
    failed.value = true;
  }
}

watch(isNarrow, () => { expanded.value = false; });
onMounted(() => {
  if (props.loadCurrent) load();
});
</script>

<style scoped>
.document-trigger {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent-text);
  font: inherit;
  text-align: left;
  text-decoration: underline;
  text-underline-position: under;
  cursor: pointer;
}

.document-text {
  padding: 16px 20px;
  font-size: 14px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.document-text :deep(p),
.document-text :deep(ul),
.document-text :deep(ol) {
  margin-block: 0 12px;
}

.document-text :deep(h2),
.document-text :deep(h3),
.document-text :deep(h4) {
  margin-block: 20px 8px;
  font-size: 1.06em;
  font-weight: 650;
}

.document-text > :deep(:first-child) {
  margin-block-start: 0;
}

.document-text > :deep(:last-child) {
  margin-block-end: 0;
}
</style>
