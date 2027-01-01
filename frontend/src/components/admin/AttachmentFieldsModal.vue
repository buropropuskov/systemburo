<template>
  <BaseModal
    :show="true"
    appear
    title="Настройка полей"
    width="min(840px, 95vw)"
    content-class="attachment-fields-editor"
    content-testid="attachment-fields-modal"
    :z-index="12000"
    :closable="!isSaving"
    :close-on-overlay="!isSaving"
    @close="requestClose"
  >
    <template #header>
      <div class="fields-heading">
        <h2>Настройка полей</h2>
        <span
          v-if="attachmentName"
          :title="attachmentName"
        >{{ attachmentName }}</span>
      </div>
    </template>

    <div
      v-if="loading"
      class="modal-state"
    >
      <LoaderSpinner label="Загрузка настройки полей..." />
    </div>
    <template v-else>
      <div
        class="fields-tabs"
        role="group"
        aria-label="Группы полей"
      >
        <button
          v-for="tab in tabs"
          :key="tab.key"
          type="button"
          :aria-label="tab.label"
          :aria-pressed="activeTab === tab.key"
          :data-testid="`fields-tab-${tab.key}`"
          @click="activeTab = tab.key"
        >
          <template v-if="tab.key === 'custom'">
            <span class="wide-only">{{ tab.label }}</span>
            <span class="compact-only">Доп. поля</span>
          </template>
          <template v-else>
            {{ tab.label }}
          </template>
        </button>
      </div>

      <fieldset
        class="fields-body"
        :disabled="isSaving"
      >
        <div
          v-for="group in groups"
          v-show="activeTab === group.key"
          :key="group.key"
        >
          <div class="matrix">
            <div class="matrix-head">
              <strong>Поле в заявке</strong>
              <span>Показывать</span>
              <span>Обязательно</span>
            </div>
            <div
              v-for="field in group.fields"
              :key="field.key"
              class="matrix-row"
              :class="{ 'is-hidden': !field.visible }"
              :data-testid="`field-row-${field.key}`"
            >
              <span>{{ field.label }}</span>
              <ToggleSwitch
                v-model="field.visible"
                :input-label="`Показывать — ${field.label}`"
                :data-testid="`field-visible-${field.key}`"
              />
              <ToggleSwitch
                v-if="field.requirable"
                v-model="field.required"
                :disabled="!field.visible"
                :input-label="`Обязательно — ${field.label}`"
                :data-testid="`field-required-${field.key}`"
              />
              <span
                v-else
                class="matrix-dash"
                title="Обязательность не настраивается"
              >—</span>
            </div>
          </div>
          <p class="fields-hint">
            Скрытые поля не видны при подаче заявки. Обязательные нужно заполнить перед отправкой.
          </p>
        </div>

        <div
          v-show="activeTab === 'custom'"
          ref="customPanel"
          class="custom-body"
        >
          <p class="custom-hint">
            Произвольные текстовые поля заявки. Стрелки справа задают порядок в форме подачи.
          </p>

          <div
            v-if="!customFields.length"
            class="custom-empty"
          >
            Дополнительных полей нет
          </div>

          <div
            v-else
            class="ctable"
          >
            <div class="ctable-head">
              <span>Заголовок</span>
              <span>Плейсхолдер</span>
              <span class="ctable-head--c">Обязательно</span>
              <span />
            </div>
            <div class="ctable-scroll">
              <div
                v-for="(cf, i) in customFields"
                :key="cf.uid"
                class="ctable-row"
                :data-testid="`custom-row-${i}`"
              >
                <input
                  v-model="cf.label"
                  type="text"
                  aria-label="Заголовок"
                  class="lk-input ctable-input"
                  :class="{ 'ctable-input--invalid': invalidCustomUid === cf.uid }"
                  maxlength="200"
                  placeholder="Заголовок"
                  :data-testid="`custom-label-${i}`"
                  @input="invalidCustomUid === cf.uid && (invalidCustomUid = null)"
                >
                <input
                  v-model="cf.placeholder"
                  type="text"
                  aria-label="Плейсхолдер"
                  class="lk-input ctable-input"
                  maxlength="200"
                  placeholder="Плейсхолдер"
                  :data-testid="`custom-placeholder-${i}`"
                >
                <div class="ctable-req">
                  <span class="compact-only">Обязательно</span>
                  <ToggleSwitch
                    v-model="cf.required"
                    :input-label="`Обязательно — ${cf.label || i + 1}`"
                    :data-testid="`custom-required-${i}`"
                  />
                </div>
                <div class="ctable-ctl">
                  <button
                    type="button"
                    class="order-btn"
                    aria-label="Переместить выше"
                    :disabled="i === 0"
                    :data-testid="`custom-up-${i}`"
                    @click="moveCustom(i, -1)"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    class="order-btn"
                    aria-label="Переместить ниже"
                    :disabled="i === customFields.length - 1"
                    :data-testid="`custom-down-${i}`"
                    @click="moveCustom(i, 1)"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    class="custom-delete"
                    aria-label="Удалить поле"
                    :data-testid="`custom-delete-${i}`"
                    @click="removeCustom(i)"
                  >
                    ×
                  </button>
                </div>
              </div>
            </div>
          </div>

          <button
            type="button"
            class="lk-button lk-button--ghost custom-add"
            data-testid="custom-add"
            @click="addCustom"
          >
            + Добавить поле
          </button>
        </div>
      </fieldset>
    </template>

    <template #actions>
      <div class="fields-actions">
        <button
          type="button"
          class="preview-link"
          aria-label="Как выглядит заявка"
          :disabled="loading || isSaving"
          data-testid="fields-preview"
          @click="showPreview = true"
        >
          <AppIcon
            name="applicationOpen"
            :size="17"
          />
          <span class="wide-only">Как выглядит заявка</span>
          <span class="compact-only">Заявка</span>
        </button>
        <button
          type="button"
          class="lk-button lk-button--ghost"
          :disabled="isSaving"
          @click="requestClose"
        >
          Отмена
        </button>
        <button
          type="button"
          class="lk-button lk-button--primary"
          :disabled="loading || isSaving || !isDirty"
          data-testid="fields-save"
          @click="save"
        >
          {{ isSaving ? 'Сохранение...' : 'Сохранить' }}
        </button>
      </div>
    </template>
  </BaseModal>
  <AttachmentFieldsPreview
    v-if="showPreview"
    :name="attachmentName"
    :fields="fields"
    :groups="groups"
    :custom-fields="customFields"
    @close="showPreview = false"
  />
</template>

<script>
import BaseModal from '@/components/ui/BaseModal.vue';
import AppIcon from '@/components/icons/AppIcon.vue';
import AttachmentFieldsPreview from './AttachmentFieldsPreview.vue';
import {
  getFieldConfig, saveFieldConfig,
  createCustomField, updateCustomField, deleteCustomField,
} from '@/api/attachment-templates';
import { useDeletionsStore } from '@/stores/deletions';
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue';
import LoaderSpinner from '@/components/ui/LoaderSpinner.vue';

// Подписи групп полей реестра. Порядок групп в ответе сохраняется (common впереди),
// поэтому собираем группы в порядке появления полей.
const GROUP_LABELS = {
  common: 'Общие',
  people: 'Сотрудники',
  cars: 'Транспорт',
  items: 'ТМЦ',
};

// apiRequest разворачивает ошибку envelope в { message }, а успешный
// RespondMessage — в строку. Не считать отказ выполненным шагом при повторе.
function checked(data) {
  if (data == null || (typeof data === 'object' && 'message' in data)) {
    throw new Error(data?.message || 'Нет подтверждения операции');
  }
  return data;
}

function fieldBody(cf, sortOrder) {
  return {
    label: cf.label.trim(),
    placeholder: cf.placeholder || '',
    sortOrder,
    isRequired: cf.required,
  };
}

export default {
  name: 'AttachmentFieldsModal',
  components: { AppIcon, BaseModal, ToggleSwitch, LoaderSpinner, AttachmentFieldsPreview },
  props: {
    uniqueAttachmentId: { type: Number, required: true },
    attachmentName: { type: String, default: '' },
    attachmentType: { type: String, default: '' },
  },
  emits: ['close', 'saved'],
  data() {
    return {
      loading: true,
      activeTab: null,
      showPreview: false,
      isSaving: false,
      fields: [],
      // Последнее подтверждённое состояние. После обрыва PUT результат неизвестен.
      original: '',
      // Кастомные поля редактируются в памяти, коммитятся одним "Сохранить" вместе
      // с базовыми. Порядок в массиве = sort_order. uid - стабильный ключ списка
      // (id у новых строк ещё нет, нужен счётчик, иначе reorder путает инпуты).
      customFields: [],
      deletedCustomIds: [],
      customUidSeq: 0,
      invalidCustomUid: null,
    };
  },
  computed: {
    groups() {
      const out = [];
      const byKey = new Map();
      this.fields.forEach((f) => {
        // Залоченные (даты/время) не настраиваются - не показываем в модалке (#529).
        if (f.locked) return;
        let group = byKey.get(f.group);
        if (!group) {
          group = { key: f.group, label: GROUP_LABELS[f.group] || f.group, fields: [] };
          byKey.set(f.group, group);
          out.push(group);
        }
        group.fields.push(f);
      });
      return out;
    },
    tabs() {
      return [...this.groups, { key: 'custom', label: 'Дополнительные поля' }];
    },
    // Тело PUT: только настраиваемые поля (залоченные бэк игнорирует).
    payload() {
      return this.fields
        .filter((f) => !f.locked)
        .map((f) => ({ key: f.key, visible: f.visible, required: f.required }));
    },
    isBaseDirty() {
      return JSON.stringify(this.payload) !== this.original;
    },
    isCustomDirty() {
      return this.deletedCustomIds.length > 0 || this.customFields.some((cf, i) =>
        cf.id == null || cf.confirmed !== JSON.stringify(fieldBody(cf, i)));
    },
    isDirty() {
      return this.isBaseDirty || this.isCustomDirty;
    },
  },
  mounted() {
    this.load();
  },
  methods: {
    requestClose() {
      if (!this.isSaving && !this.showPreview) this.$emit('close');
    },
    async load() {
      this.loading = true;
      try {
        const data = checked(await getFieldConfig(this.uniqueAttachmentId));
        const base = Array.isArray(data?.base) ? data.base : [];
        this.fields = base.map((f) => ({
          key: f.key,
          label: f.label,
          group: f.group,
          visible: f.visible,
          required: f.required,
          requirable: f.requirable,
          locked: f.locked,
        }));
        this.activeTab = this.groups.find((group) => group.key === this.attachmentType)?.key
          || this.groups.find((group) => group.key !== 'common')?.key
          || this.tabs[0].key;
        this.original = JSON.stringify(this.payload);

        const custom = Array.isArray(data?.custom) ? data.custom : [];
        this.deletedCustomIds = [];
        this.customFields = custom.map((c) => ({
          uid: this.customUidSeq++,
          id: c.id,
          label: c.label || '',
          placeholder: c.placeholder || '',
          required: !!c.is_required,
        }));
        this.customFields.forEach((cf, i) => { cf.confirmed = JSON.stringify(fieldBody(cf, i)); });
      } catch (error) {
        console.error('Error loading field config:', error);
        useDeletionsStore().notify({ prefix: 'Не удалось загрузить ', bold: 'настройку полей', type: 'error' });
        this.requestClose();
      } finally {
        this.loading = false;
      }
    },
    addCustom() {
      this.customFields.push({
        uid: this.customUidSeq++, id: null, label: '', placeholder: '', required: false,
      });
    },
    removeCustom(i) {
      const cf = this.customFields[i];
      if (cf?.pendingCreate) {
        useDeletionsStore().notify({
          type: 'warning', bold: 'Создание поля не подтверждено',
          suffix: '. Повторите сохранение перед удалением.',
        });
        return;
      }
      if (cf?.id != null) this.deletedCustomIds.push(cf.id);
      this.customFields.splice(i, 1);
    },
    moveCustom(i, dir) {
      const j = i + dir;
      if (j < 0 || j >= this.customFields.length) return;
      const arr = this.customFields;
      [arr[i], arr[j]] = [arr[j], arr[i]];
    },
    async confirmCreate(cf) {
      try {
        const created = checked(await createCustomField(this.uniqueAttachmentId, cf.pendingCreate));
        if (!Number.isSafeInteger(created.id) || created.id <= 0) {
          throw new Error('Создание поля не подтверждено');
        }
        cf.id = created.id;
        const { label, placeholder, sortOrder, isRequired } = cf.pendingCreate;
        cf.confirmed = JSON.stringify({ label, placeholder, sortOrder, isRequired });
        cf.pendingCreate = null;
      } catch (error) {
        // Только явный отказ в проверке ввода позволяет исправить сам запрос.
        if (error?.status === 400 || error?.status === 422) cf.pendingCreate = null;
        throw error;
      }
    },
    async commitCustom(rows) {
      while (this.deletedCustomIds.length) {
        checked(await deleteCustomField(this.deletedCustomIds[0]));
        this.deletedCustomIds.shift();
      }
      for (const { cf, body } of rows) {
        // Повтор после сбоя соседней строки не должен затирать чужие правки этой.
        if (cf.confirmed === JSON.stringify(body)) continue;
        if (cf.id == null) {
          cf.pendingCreate = { ...body, createRequestId: crypto.randomUUID() };
          await this.confirmCreate(cf);
        } else {
          cf.confirmed = null;
          checked(await updateCustomField(cf.id, body));
          cf.confirmed = JSON.stringify(body);
        }
      }
    },
    async save() {
      if (!this.isDirty || this.isSaving) return;
      const emptyIndex = this.customFields.findIndex((c) => !c.label.trim());
      if (emptyIndex !== -1) {
        this.activeTab = 'custom';
        this.invalidCustomUid = this.customFields[emptyIndex].uid;
        useDeletionsStore().notify({ prefix: 'Заполните ', bold: 'заголовок поля', type: 'error' });
        await this.$nextTick();
        this.$refs.customPanel?.querySelector('.ctable-input--invalid')?.focus();
        return;
      }
      this.isSaving = true;
      try {
        const base = this.payload;
        const rows = this.customFields.map((cf, i) => ({ cf, body: fieldBody(cf, i), pending: cf.pendingCreate }));
        if (rows.some(({ cf, pending }) => cf.id == null && !pending) && !globalThis.crypto?.randomUUID) {
          useDeletionsStore().notify({
            type: 'error', bold: 'Не удалось создать поле',
            suffix: '. Откройте сайт в современном браузере по защищённому соединению.',
          });
          return;
        }
        // Записи последовательны. После обрыва сначала повторяем единственный
        // неподтверждённый POST, даже если строку переместили или переименовали.
        const retry = rows.find(row => row.pending);
        if (retry) await this.confirmCreate(retry.cf);
        if (this.isBaseDirty) {
          this.original = null;
          checked(await saveFieldConfig(this.uniqueAttachmentId, base));
          this.original = JSON.stringify(base);
        }
        if (this.isCustomDirty) await this.commitCustom(rows);
        if (base !== this.payload || rows.length !== this.customFields.length || rows.some(({ cf, body }, i) =>
          cf !== this.customFields[i] || JSON.stringify(body) !== JSON.stringify(fieldBody(cf, i)))) {
          useDeletionsStore().notify({ type: 'warning', bold: 'Сохраните новые изменения в полях' });
          return;
        }
        useDeletionsStore().notify({ prefix: 'Настройка полей ', bold: 'сохранена', type: 'success' });
        this.$emit('saved');
        this.$emit('close');
      } catch (error) {
        if (error?.status === 409) {
          useDeletionsStore().notify({
            type: 'error', bold: 'Поле изменено или удалено',
            suffix: '. Скопируйте свои правки и откройте настройки заново.',
          });
          return;
        }
        console.error('Error saving field config:', error);
        useDeletionsStore().notify({ prefix: 'Не удалось ', bold: 'сохранить настройку полей', type: 'error' });
      } finally {
        this.isSaving = false;
      }
    },
  },
};
</script>

<style>
/* BaseModal переносит контейнер в body, поэтому граница стилей — content-class. */
.attachment-fields-editor.base-modal {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--text);
  font-size: 14px;
}
.attachment-fields-editor > .base-modal__body {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.attachment-fields-editor > .base-modal__header,
.attachment-fields-editor > .base-modal__actions {
  flex-shrink: 0;
}
@media (min-width: 768px) {
  .attachment-fields-editor > .base-modal__header { padding: 21px 26px; gap: 25px; }
  .attachment-fields-editor > .base-modal__actions { padding: 16px 26px; }
}
</style>

<style scoped>
.fields-heading,
.fields-actions,
.preview-link,
.fields-tabs {
  display: flex;
  align-items: center;
  min-width: 0;
}

.fields-heading {
  gap: 16px;
  flex: 1;
}

.fields-heading h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.4px;
  white-space: nowrap;
}

.fields-heading span {
  padding-left: 16px;
  border-left: 1px solid var(--border);
  font-size: 15px;
  color: var(--text-muted);
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  max-width: 100%;
}

.modal-state {
  padding: 40px;
  text-align: center;
}

.fields-tabs {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--surface);
  gap: 24px;
  border-bottom: 1px solid var(--border);
  padding: 0 27px;
}

.fields-tabs button,
.preview-link {
  font: inherit;
  font-weight: 550;
  color: var(--text-muted);
  white-space: nowrap;
  padding: 17px 0 15px;
  border: 0;
  border-bottom: 3px solid transparent;
  cursor: pointer;
  background: none;
}

.fields-tabs button[aria-pressed="true"] {
  border-color: var(--accent);
  color: var(--accent-text);
  font-weight: 650;
}

.fields-tabs button:hover,
.preview-link:hover {
  color: var(--accent-text);
}

.fields-body {
  border: 0;
  padding: 20px 26px 23px;
  margin: 0;
  min-width: 0;
}

.matrix,
.ctable {
  border: 1px solid var(--border);
  border-radius: 16px;
  overflow: hidden;
}

.matrix-head,
.matrix-row {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(0, 1fr) 146px 146px;
  min-height: 46px;
  padding: 0 8px 0 20px;
}

.matrix-head > :not(:first-child),
.matrix-row > :not(:first-child) {
  justify-self: center;
  white-space: nowrap;
}

.matrix-head,
.ctable-head {
  background: var(--surface-2);
  font-weight: 600;
  font-size: 13px;
  min-height: 42px;
}

.matrix-row,
.ctable-row {
  border-top: 1px solid var(--border);
}

.matrix-row > span:first-child {
  overflow-wrap: anywhere;
  padding: 7px 0;
}

.matrix-row.is-hidden,
.matrix-dash {
  color: var(--text-muted);
}

.fields-hint,
.custom-hint,
.custom-empty {
  padding: 18px 0 0;
  margin: 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.55;
}
.custom-hint { padding: 0 0 12px; }
.custom-empty { padding: 12px 0; }

.fields-actions {
  width: 100%;
  gap: 12px;
}

.fields-actions .lk-button {
  padding: 9px 19px;
  font-size: 13px;
  font-weight: 600;
  min-height: 36px;
}

.preview-link {
  margin-right: auto;
  gap: 8px;
  padding: 0;
  border: 0;
  color: var(--accent-text);
  font-size: 13px;
  min-height: 36px;
}
.preview-link:disabled { opacity: 0.5; cursor: default; }
.preview-link:hover:not(:disabled) { text-decoration: underline; }

.ctable-head,
.ctable-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr)) 108px 96px;
  gap: 8px;
  align-items: center;
  padding: 7px 12px;
}

.ctable-head--c { text-align: center; }
.ctable-input--invalid { border-color: var(--danger); }
.ctable-input { width: 100%; min-width: 0; }
.ctable-req { display: flex; justify-content: center; }
.compact-only { display: none; }

.ctable-ctl {
  display: flex;
  gap: 4px;
  align-items: center;
  justify-content: flex-end;
}

.order-btn {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-tint);
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text);
  font-size: 14px;
  cursor: pointer;
  transition: background 0.2s ease, color 0.2s ease;
}

.order-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 18%, var(--surface));
  color: var(--text);
}

.order-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.custom-delete {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  border-radius: 50%;
  color: var(--danger-text);
  font-size: 20px;
  cursor: pointer;
  transition: background 0.2s ease;
}

.custom-delete:hover {
  background: var(--danger-bg);
}

.custom-add {
  margin-top: 12px;
}

@media (max-width: 767.98px) {
  .fields-heading { flex-direction: column; align-items: flex-start; gap: 2px; }
  .fields-heading h2 { font-size: 16px; }
  .fields-heading span { font-size: 13px; padding: 0; border: 0; }
  .fields-tabs { gap: 16px; padding: 0 16px; }
  .fields-tabs button { font-size: 13px; padding: 13px 0 11px; }
  .fields-body { padding: 14px 16px; }
  .matrix-head,
  .matrix-row { grid-template-columns: minmax(0, 1fr) 100px 100px; padding: 0 4px 0 12px; }
  .matrix-head { font-size: 12px; }
  .matrix-row { font-size: 13px; }
  .matrix-row :deep(.toggle-switch) { min-height: 44px; padding-inline: 5px; }
  .fields-actions { gap: 8px; }
  .fields-actions .lk-button { padding: 8px 14px; min-height: 40px; }
}

@media (max-width: 620px) {
  .wide-only, .ctable-head { display: none; }
  .compact-only { display: inline; }
  .ctable-row { grid-template-columns: 1fr auto; padding: 12px; }
  .ctable-row:first-child { border-top: 0; }
  .ctable-input { grid-column: 1 / -1; font-size: 16px; }
  .ctable-req { align-items: center; justify-content: flex-start; gap: 6px; font-size: 12px; }
  .order-btn, .custom-delete { width: 36px; height: 40px; }
  .fields-actions .lk-button { padding: 8px 12px; }
}

@media (max-width: 420px) {
  .fields-tabs { padding: 0 12px; gap: 12px; }
  .fields-tabs button { font-size: 12px; }
  .fields-body { padding: 12px; }
  .matrix-head,
  .matrix-row { grid-template-columns: minmax(0, 1fr) 79px 85px; padding: 0 4px 0 9px; }
  .matrix-head { font-size: 11px; }
  .fields-actions .lk-button { font-size: 12px; padding: 8px 9px; }
  .preview-link { font-size: 12px; gap: 4px; }
}
</style>
