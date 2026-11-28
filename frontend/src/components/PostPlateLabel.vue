<template>
  {{ number }}
  <small v-if="similar">Похожие номера</small>
</template>

<script setup>
defineProps({
  number: String,
  similar: Boolean,
});
</script>
