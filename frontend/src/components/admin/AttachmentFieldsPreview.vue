<template>
  <BaseModal
    :show="true"
    appear
    title="Как выглядит заявка"
    width="min(840px, 95vw)"
    content-testid="fields-preview-modal"
    :z-index="12010"
    @close="$emit('close')"
  >
    <div class="fields-preview">
      <h3 v-if="name">
        {{ name }}
      </h3>
      <p>Пример полей по текущим настройкам. Звёздочкой отмечены обязательные поля.</p>
      <fieldset disabled>
        <CustomFieldsSection
          v-if="custom.length"
          :fields="custom"
          data-testid="fields-preview-custom"
        />
        <section
          v-if="hasCommon"
          data-testid="fields-preview-dates"
        >
          <div class="preview-grid">
            <label
              v-for="field in dates"
              :key="field.key"
            >
              <span>{{ field.label }}<span
                v-if="field.required"
                class="required"
              > *</span></span>
              <input
                class="lk-input"
                :type="field.key.startsWith('entry_date') ? 'date' : 'time'"
              >
            </label>
            <ToggleSwitch
              v-for="flag in switches"
              :key="flag.key"
              disabled
            >
              {{ flag.label }}
            </ToggleSwitch>
          </div>
        </section>

        <section
          v-for="group in sections"
          :key="group.key"
        >
          <h3>{{ group.label }}</h3>
          <div class="preview-grid">
            <label
              v-for="field in group.fields"
              :key="field.key"
              :data-testid="`fields-preview-${field.key}`"
              :class="{ 'preview-check': field.key === 'pd_consent' }"
            >
              <input
                v-if="field.key === 'pd_consent'"
                type="checkbox"
              >
              <span>
                {{ field.label }}<span
                  v-if="field.required"
                  class="required"
                > *</span>
              </span>
              <select
                v-if="isChoice(field.key)"
                class="lk-select"
              >
                <option>Выберите из списка</option>
              </select>
              <input
                v-else-if="field.key !== 'pd_consent'"
                class="lk-input"
                :type="field.key === 'quantity' ? 'number' : 'text'"
              >
            </label>
          </div>
        </section>
      </fieldset>
    </div>

    <template #actions>
      <button
        type="button"
        class="lk-button lk-button--ghost"
        data-testid="fields-preview-back"
        @click="$emit('close')"
      >
        К настройкам
      </button>
    </template>
  </BaseModal>
</template>

<script>
import BaseModal from '@/components/ui/BaseModal.vue';
import CustomFieldsSection from '@/components/CreateApplication/CustomFieldsSection.vue';
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue';

export default {
  name: 'AttachmentFieldsPreview',
  components: { BaseModal, CustomFieldsSection, ToggleSwitch },
  props: {
    name: { type: String, default: '' },
    fields: { type: Array, required: true },
    groups: { type: Array, required: true },
    customFields: { type: Array, required: true },
  },
  emits: ['close'],
  computed: {
    config() {
      return Object.fromEntries(this.fields.map((field) => [field.key, field]));
    },
    dates() {
      const titles = { entry_date_from: 'Дата действия с', entry_date_to: 'Дата действия по',
        entry_time_from: 'Время с', entry_time_to: 'Время по' };
      return Object.entries(titles).filter(([key]) => this.config[key]?.visible)
        .map(([key, label]) => ({ key, label, required: this.config[key].required }));
    },
    switches() {
      return [
        { key: 'roof_access', label: 'Доступ на крышу' },
        { key: 'free_parking', label: 'Бесплатная парковка' },
      ].filter(({ key }) => this.config[key]?.visible);
    },
    hasCommon() {
      return this.fields.some((field) => field.group === 'common' && field.visible);
    },
    custom() {
      return this.customFields.map((field) => ({
        id: field.uid,
        label: field.label.trim() || 'Без заголовка',
        placeholder: field.placeholder,
        is_required: field.required,
      }));
    },
    // Рабочие формы при открытии запрашивают справочники. Для примера
    // показываем только настроенные поля, без загрузки и ввода данных.
    sections() {
      return this.groups
        .filter((group) => group.key !== 'common')
        .map((group) => ({ ...group, fields: group.fields.filter((field) => field.visible) }))
        .filter((group) => group.fields.length);
    },
  },
  methods: {
    isChoice(key) {
      return ['citizenship', 'target_tables', 'unloading_places', 'passage_tables', 'mark'].includes(key);
    },
  },
};
</script>

<style scoped>
.fields-preview {
  padding: 18px 22px;
  color: var(--text);
  overflow-wrap: anywhere;
}

.fields-preview p {
  margin: 0 0 18px;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.55;
}

.fields-preview h3 {
  margin: 0 0 10px;
  font-size: 15px;
}

.fields-preview fieldset {
  margin: 0;
  border: 0;
  padding: 0;
  min-width: 0;
  pointer-events: none;
}

.fields-preview :deep(.custom-fields),
.preview-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  padding: 0;
  border: 0;
}

.fields-preview :deep(.custom-fields__item),
.preview-grid input,
.preview-grid select {
  min-width: 0;
  width: 100%;
}

.fields-preview :deep(.date-range-section),
.fields-preview section {
  margin-top: 20px;
  padding-top: 20px;
  border-top: 1px solid var(--border);
}

.preview-grid label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  color: var(--text-muted);
}

.preview-grid .preview-check {
  grid-column: 1 / -1;
  flex-direction: row;
  align-items: center;
}

.preview-check input { width: auto; }
.required { color: var(--danger-text); }

@media (max-width: 620px) {
  .fields-preview { padding: 14px; }
  .fields-preview :deep(.custom-fields),
  .preview-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
