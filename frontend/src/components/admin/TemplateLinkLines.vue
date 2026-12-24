<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue'
defineEmits(['select'])
const svg = ref(null)
const paths = ref([])
let root, size, changes, frame
function draw() {
  const box = root.getBoundingClientRect()
  const sheet = root.querySelector('.xv-table-wrap')?.getBoundingClientRect()
  if (!sheet || !sheet.width) {
    paths.value = []
    return
  }
  const visible = []
  for (const label of root.querySelectorAll('[data-bind-ref]')) {
    const ref = label.dataset.bindRef
    if (!/^[A-Z]{1,3}\d+$/.test(ref)) continue
    const b = label.getBoundingClientRect()
    const v = b.top + b.height / 2
    if (!b.width || v < box.top || v > box.bottom) continue
    const cell = root.querySelector('[data-cell-ref="' + ref + '"]')
    if (!cell) continue
    const a = cell.getBoundingClientRect()
    const x = a.left + a.width / 2
    const y = a.top + a.height / 2
    if (x < sheet.left || x > sheet.right || y < sheet.top || y > sheet.bottom) continue
    const u = b.left - box.left
    const w = v - box.top
    const sx = x - box.left
    const sy = y - box.top
    visible.push({ ref, d: 'M'+sx+' '+sy+' C '+(sx+45)+' '+sy+' '+(u-95)+' '+w+' '+u+' '+w })
  }
  paths.value = visible
}
function schedule() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(draw)
}
onMounted(() => {
  root = svg.value.parentElement
  root.addEventListener('scroll', schedule, true)
  size = new ResizeObserver(schedule)
  size.observe(root)
  changes = new MutationObserver(schedule)
  for (const el of root.children) {
    if (el !== svg.value) changes.observe(el, { subtree: true, childList: true, attributes: true })
  }
  schedule()
})
onBeforeUnmount(() => {
  size?.disconnect()
  changes?.disconnect()
  root?.removeEventListener('scroll', schedule, true)
  cancelAnimationFrame(frame)
})
</script>
<template>
  <svg
    ref="svg"
    aria-hidden="true"
  >
    <g
      v-for="(path,index) in paths"
      :key="index"
      @click="$emit('select', path.ref)"
    >
      <path
        :d="path.d"
        stroke-width="9"
        stroke="transparent"
      />
      <path
        :d="path.d"
        stroke-width="1.5"
        stroke="currentColor"
      />
    </g>
  </svg>
</template>
<style scoped>
svg { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; z-index:2; color:var(--accent); fill:none }
g { pointer-events:stroke; cursor:pointer; opacity:.6 }
g:hover { opacity:1 }
@media(max-width:850px) { svg { display:none } }
</style>
