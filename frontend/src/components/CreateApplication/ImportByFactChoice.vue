<template>
  <div class="fact-choice">
    <p v-if="taken && choice" class="fact-choice__message">
      Машина из строки {{ choice }} изменена вручную и остаётся в списке.
    </p>
    <template v-else-if="taken">
      <p class="fact-choice__message">Машина «По&nbsp;факту» уже в заявке.</p>
      <p class="bim__pending-hint">{{ skipped }}</p>
    </template>
    <template v-else>
      <span class="input__label">Какую машину «По факту» добавить?</span>
      <BaseDropdown
        :model-value="choice"
        :options="options"
        placeholder="Выберите одну строку"
        teleport
        @update:model-value="$emit('choose', $event)"
      />
    </template>
  </div>
</template>

<script>
import BaseDropdown from '@/components/ui/BaseDropdown.vue';

export default {
  name: 'ImportByFactChoice',
  components: { BaseDropdown },
  props: {
    rows: { type: Array, required: true },
    taken: Boolean,
    choice: { type: Number, default: null },
  },
  emits: ['choose'],
  computed: {
    options() {
      return [...this.rows.map(({ row_number: id, vehicle }) => ({
        id, name: [`Строка ${id}`, vehicle.car_brand?.trim()].filter(Boolean).join(' · '),
      })), { id: 0, name: 'Не добавлять' }];
    },
    skipped() {
      const [a, b] = this.rows;
      if (!b) return `Строка ${a.row_number} пропущена.`;
      if (this.rows.length === 2) return `Строки ${a.row_number} и ${b.row_number} пропущены.`;
      return `Пропущено строк «По факту»: ${this.rows.length}.`;
    },
  },
};
</script>

<style scoped>
.fact-choice { min-width: 0; max-width: 360px; }
.fact-choice__message { font-size: 14px; font-weight: 600; margin: 0 0 4px; line-height: 1.45; text-wrap: balance; }
.bim__pending-hint { margin: 0; font-size: 13px; color: var(--text-muted); }
.input__label { display: block; font-size: 13px; color: var(--text-muted); margin-bottom: 7px; line-height: 1.45; }
.fact-choice .base-dropdown { width: 100%; }
</style>
