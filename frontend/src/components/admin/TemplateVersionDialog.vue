<script setup>
import { computed } from 'vue'
import BaseModal from '@/components/ui/BaseModal.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'

const props = defineProps({
  dialog: { type: String, required: true },
  sourceIssue: { type: String, default: '' },
  filename: { type: String, required: true },
  replacementName: { type: String, default: '' },
  mappingCount: { type: Number, required: true },
  form: { type: Object, required: true },
  previewError: { type: String, default: '' },
  busy: Boolean,
  needsSource: Boolean,
  cannotSave: Boolean,
  versionsUnknown: Boolean,
})
const keep = defineModel('keep', { type: Boolean, required: true })
const emit = defineEmits(['cancel', 'discard', 'save', 'upload', 'disable', 'recover'])

const modalNotes = {
  disable: 'Новые бланки не будут формироваться. Все сохранённые версии останутся доступны.',
  leave: 'Если выйти без сохранения, изменения в редакторе будут потеряны.',
}
const modalTitles = {
  upload: 'Заменить файл', disable: 'Отключить генерацию?',
  save: 'Сохранить версию', leave: 'Сохранить изменения?',
}
const sourceTitles = {
  missing: 'Исходная версия удалена',
  unavailable: 'Тип вложения недоступен',
  unknown: 'Не удалось проверить версии',
}
const dialogTitle = computed(() => props.dialog === 'source' ? sourceTitles[props.sourceIssue] : modalTitles[props.dialog])
</script>
<template>
  <BaseModal
    v-if="dialogTitle"
    :show="true"
    width="min(565px,92vw)"
    :z-index="1010"
    :title="dialogTitle"
    :closable="!busy"
    @close="emit('cancel')"
  >
    <div class="details">
      <template v-if="dialog === 'source'">
        <p>Привязки и границы списков остались в этой вкладке.</p>
        <p v-if="sourceIssue === 'missing'">
          Выберите файл Excel, чтобы перенести правки в новый черновик. Действующий бланк не изменится.
        </p>
        <p v-else>
          Оставьте вкладку открытой и повторите проверку, когда вложение станет доступно.
        </p>
      </template>
      <template v-else-if="dialog === 'upload'">
        <p>Файл откроется в редакторе. Сохранённые версии останутся без изменений.</p>
        <b>{{ replacementName }}</b>
        <p v-if="sourceIssue">
          Перенесём текущие привязки и границы. Перед сохранением черновика проверьте ячейки.
        </p>
        <ToggleSwitch
          v-else
          v-model="keep"
        >
          Взять текущие привязки и границы
        </ToggleSwitch>
      </template>
      <p v-else-if="modalNotes[dialog]">
        {{ modalNotes[dialog] }}
      </p>
      <template v-else>
        <p>Файл, границы списков и привязки сохранятся вместе. Черновик можно открыть в разделе «Версии».</p>
        <b>{{ filename }}</b>
        <p>Привязок — {{ mappingCount }}<span v-if="form.maxListRows"> · Строки {{ form.listStartRow }}–{{ form.listEndRow }}</span></p>
        <p
          v-if="previewError"
          role="alert"
        >
          {{ previewError }}
        </p>
      </template>
    </div>
    <template #actions>
      <div class="bar confirm">
        <button
          v-if="dialog === 'leave'"
          class="text danger"
          :disabled="busy"
          @click="emit('discard')"
        >
          Выйти без сохранения
        </button>
        <div class="space" />
        <button
          v-if="dialog === 'save'"
          class="lk-button lk-button--ghost"
          :disabled="busy"
          @click="emit('save', false)"
        >
          Оставить черновиком
        </button>
        <button
          v-else
          class="lk-button lk-button--ghost"
          :disabled="busy"
          @click="emit('cancel')"
        >
          {{ dialog === 'leave' || dialog === 'source' ? 'Остаться' : 'Отмена' }}
        </button>
        <button
          v-if="dialog === 'source'"
          class="lk-button lk-button--primary"
          :disabled="busy"
          @click="emit('recover')"
        >
          {{ sourceIssue === 'missing' ? 'Выбрать файл' : 'Повторить проверку' }}
        </button>
        <button
          v-else-if="dialog === 'upload'"
          class="lk-button lk-button--primary"
          :disabled="busy"
          @click="emit('upload')"
        >
          Открыть в редакторе
        </button>
        <button
          v-else-if="dialog === 'disable'"
          class="lk-button lk-button--primary"
          :disabled="busy"
          @click="emit('disable')"
        >
          Отключить
        </button>
        <button
          v-else-if="dialog === 'leave' && !needsSource"
          class="lk-button lk-button--primary"
          :disabled="busy || cannotSave"
          @click="emit('save', false)"
        >
          В черновик
        </button>
        <button
          v-else-if="dialog === 'save' && !sourceIssue"
          class="lk-button lk-button--primary"
          :disabled="busy || !!previewError || versionsUnknown"
          @click="emit('save', true)"
        >
          Сохранить и включить
        </button>
      </div>
    </template>
  </BaseModal>
</template>
<style scoped>
.details { display:grid; gap:16px; padding:22px 26px; overflow-wrap:anywhere; }
.details p { margin:0; line-height:1.55; max-width:42ch; color:var(--text-muted); }
.bar,.text { display:flex; align-items:center; gap:14px; min-width:0; }
.bar { width:100%; font-size:13px; }
.space { flex:1; }
button { white-space:nowrap; cursor:pointer; font:inherit; }
button:disabled { opacity:.5; cursor:default; }
.lk-button { padding:9px 16px; font-size:13px; font-weight:600; min-height:36px; border-radius:999px; }
.text { background:none; border:0; color:var(--danger-text); font-size:14px; font-weight:550; gap:8px; padding:0; }
.text:hover { text-decoration:underline; }
@media(max-width:850px) {
  .bar { gap:8px; }
  .lk-button { padding:8px 12px; font-size:12px; }
}
@media(max-width:570px) {
  .confirm { display:grid; grid-template-columns:1fr; }
  .confirm .space { display:none; }
  .confirm .text { justify-content:center; padding:5px; }
}
</style>
