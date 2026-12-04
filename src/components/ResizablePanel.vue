<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    modelValue: number
    min: number
    max: number
    label: string
    /** 额外显示在标题旁的说明，例如命中的档位 */
    badge?: string
    badgeTone?: 'ok' | 'warn' | 'info'
  }>(),
  { badge: '', badgeTone: 'info' },
)

const emit = defineEmits<{
  'update:modelValue': [value: number]
  measure: [contentWidth: number]
}>()

const canvasEl = ref<HTMLDivElement | null>(null)
const handleEl = ref<HTMLDivElement | null>(null)
const draft = ref(String(props.modelValue))
let ro: ResizeObserver | null = null
let dragging = false
let startX = 0
let startWidth = 0

watch(
  () => props.modelValue,
  (v) => {
    if (!dragging) draft.value = String(Math.round(v))
  },
)

function clamp(v: number) {
  return Math.min(props.max, Math.max(props.min, Math.round(v)))
}

function commit(v: number) {
  emit('update:modelValue', clamp(v))
}

function onInputCommit(e: Event) {
  const target = e.target as HTMLInputElement
  const n = Number(target.value)
  if (Number.isFinite(n)) commit(n)
  draft.value = String(clamp(props.modelValue))
}

function onKeydown(e: KeyboardEvent) {
  const step = e.shiftKey ? 10 : 1
  let next: number | null = null
  switch (e.key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      next = props.modelValue - step
      break
    case 'ArrowRight':
    case 'ArrowUp':
      next = props.modelValue + step
      break
    case 'PageDown':
      next = props.modelValue - 20
      break
    case 'PageUp':
      next = props.modelValue + 20
      break
    case 'Home':
      next = props.min
      break
    case 'End':
      next = props.max
      break
  }
  if (next !== null) {
    e.preventDefault()
    commit(next)
  }
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  dragging = true
  startX = e.clientX
  startWidth = props.modelValue
  handleEl.value?.setPointerCapture(e.pointerId)
  handleEl.value?.classList.add('is-dragging')
  e.preventDefault()
}

function onPointerMove(e: PointerEvent) {
  if (!dragging) return
  commit(startWidth + (e.clientX - startX))
}

function onPointerUp(e: PointerEvent) {
  if (!dragging) return
  dragging = false
  handleEl.value?.releasePointerCapture(e.pointerId)
  handleEl.value?.classList.remove('is-dragging')
  draft.value = String(Math.round(props.modelValue))
}

onMounted(() => {
  if (!canvasEl.value) return
  ro = new ResizeObserver((entries) => {
    const w = entries[0]?.contentRect.width
    if (typeof w === 'number') emit('measure', Math.round(w))
  })
  ro.observe(canvasEl.value)
})

onBeforeUnmount(() => ro?.disconnect())
</script>

<template>
  <section class="rp" :style="{ width: modelValue + 'px' }">
    <header class="rp__head">
      <div class="rp__title">
        <span>{{ label }}</span>
        <span v-if="badge" class="rp__badge" :data-tone="badgeTone">{{ badge }}</span>
      </div>
      <div class="rp__num">
        <input
          v-model="draft"
          type="number"
          :min="min"
          :max="max"
          step="1"
          :aria-label="`${label}宽度（像素）`"
          @change="onInputCommit"
          @keydown.enter="onInputCommit"
        />
        <span>px</span>
      </div>
    </header>

    <div ref="canvasEl" class="rp__canvas">
      <slot />
    </div>

    <div
      ref="handleEl"
      class="rp__handle"
      role="slider"
      tabindex="0"
      :aria-label="`拖拽调整${label}宽度`"
      :aria-valuemin="min"
      :aria-valuemax="max"
      :aria-valuenow="Math.round(modelValue)"
      aria-orientation="horizontal"
      @keydown="onKeydown"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    >
      <span class="rp__handle-grip" aria-hidden="true"></span>
      <span class="rp__handle-hint">拖我 · ←→ 微调 · Shift 加速</span>
    </div>
  </section>
</template>

<style scoped>
.rp {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 0 0 auto;
  border: 1px solid #c9d1e0;
  border-radius: 14px;
  background: #f6f8fc;
  padding: 10px 12px 14px;
  box-sizing: border-box;
}
.rp__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 700;
  color: #2b3445;
}
.rp__title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.rp__badge {
  font-size: 11.5px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  white-space: nowrap;
}
.rp__badge[data-tone='info'] { background: #e7eefc; color: #2f5bd8; }
.rp__badge[data-tone='ok'] { background: #e3f7ec; color: #177245; }
.rp__badge[data-tone='warn'] { background: #fdecec; color: #c92a2a; }
.rp__num {
  display: flex;
  align-items: center;
  gap: 3px;
  color: #626b7d;
  font-weight: 600;
}
.rp__num input {
  width: 64px;
  padding: 3px 6px;
  font: inherit;
  font-size: 12.5px;
  border: 1px solid #c2cad8;
  border-radius: 8px;
  text-align: right;
}
.rp__num input:focus {
  outline: 2px solid #2f6fed;
  outline-offset: 1px;
}
.rp__canvas {
  min-height: 120px;
  border-radius: 10px;
  background: #fff;
  background-image: linear-gradient(0deg, #eef1f7 1px, transparent 1px),
    linear-gradient(90deg, #eef1f7 1px, transparent 1px);
  background-size: 16px 16px;
  padding: 10px;
  box-sizing: border-box;
  min-width: 0;
}
.rp__handle {
  position: absolute;
  top: 0;
  right: -7px;
  width: 14px;
  height: 100%;
  cursor: ew-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: none;
  z-index: 5;
}
.rp__handle-grip {
  width: 6px;
  height: 44px;
  border-radius: 999px;
  background: #9aa7bd;
  border: 1px solid #7c8aa3;
  transition: background 0.15s;
}
.rp__handle:hover .rp__handle-grip,
.rp__handle.is-dragging .rp__handle-grip,
.rp__handle:focus-visible .rp__handle-grip {
  background: #2f6fed;
}
.rp__handle:focus-visible {
  outline: none;
}
.rp__handle:focus-visible .rp__handle-grip {
  box-shadow: 0 0 0 4px rgba(47, 111, 237, 0.25);
}
.rp__handle-hint {
  position: absolute;
  right: 18px;
  top: 50%;
  transform: translateY(-50%);
  font-size: 11px;
  color: #5b6678;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid #d3dae6;
  padding: 3px 8px;
  border-radius: 8px;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s;
}
.rp__handle:hover .rp__handle-hint,
.rp__handle:focus-visible .rp__handle-hint {
  opacity: 1;
}
</style>
