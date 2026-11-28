<template>
  <section class="history-cards" aria-label="События входа">
    <details v-for="row in rows" :key="row.key" class="history-card">
      <summary>
        <span class="history-card__event"><slot name="badge" :event="firstEvent(row)" />
          <small v-if="row.kind !== 'row'">×{{ row.count }}</small>
        </span>
        <time :datetime="firstEvent(row).created_at">{{ formatDateTime(firstEvent(row).created_at) }}</time>
      </summary>
      <dl v-for="ev in (row.kind === 'row' ? [row.event] : row.events)" :key="ev.id">
        <template v-if="row.kind !== 'row'">
          <dt>Время</dt><dd>{{ formatDateTime(ev.created_at) }}</dd>
        </template>
        <dt>IP-адрес</dt><dd>{{ ev.ip_address || '—' }}</dd>
        <dt>Устройство</dt><dd>{{ formatDevice(ev.user_agent) || '—' }}</dd>
        <dt>Детали</dt><dd>{{ detailLabel(ev.detail) || '—' }}</dd>
      </dl>
    </details>
    <p v-if="!rows.length" class="history-empty">{{ emptyText }}</p>
  </section>
</template>

<script setup>
import { formatDateTime } from '@/utils/datetime'
import { formatDevice } from '@/utils/userAgent'
import { detailLabel } from '@/utils/authEventDetail'

defineProps({
  rows: { type: Array, required: true },
  emptyText: { type: String, required: true },
})
const firstEvent = row => row.kind === 'row' ? row.event : row.events[0]
</script>

<style scoped>
.history-cards { display: none; }
@media (max-width: 640px) {
  .history-cards { display: grid; align-content: start; gap: 8px; min-width: 0; }
  .history-card { border: 1px solid var(--border); border-radius: var(--radius-md, 15px); }
  summary { position: relative; display: grid; gap: 4px; padding: 12px 36px 12px 14px; cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary::after { content: ''; position: absolute; right: 16px; top: 50%; width: 7px; height: 7px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: translateY(-65%) rotate(45deg); }
  details[open] > summary::after { transform: rotate(225deg); }
  summary:focus-visible { outline: 2px solid var(--primary-color, #515bce); border-radius: inherit; }
  .history-card__event { font-weight: 600; }
  time, dt { font-size: .85em; color: var(--text-muted); }
  dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 5px 12px; margin: 0; padding: 10px 14px; border-top: 1px solid var(--border); }
  dd { margin: 0; overflow-wrap: anywhere; }
  .history-empty { text-align: center; }
}
</style>
