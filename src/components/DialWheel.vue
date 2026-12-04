<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { formatStops, type DialEntry, type DialType } from '../lib/exposure'

const props = defineProps<{
  type: DialType
  name: string
  entries: DialEntry[]
  currentId: string
  locked: boolean
  disabled: boolean
  /** 最近一次该拨盘的变动档差（曝光贡献），用于闪烁提示 */
  moveDelta: number | null
}>()

const emit = defineEmits<{
  (e: 'select', id: string): void
  (e: 'toggle-lock'): void
}>()

const currentIndex = computed(() =>
  Math.max(0, props.entries.findIndex((d) => d.id === props.currentId)),
)
const current = computed(() => props.entries[currentIndex.value])
const prev = computed(() => props.entries[currentIndex.value - 1])
const next = computed(() => props.entries[currentIndex.value + 1])

// 拖动选择：指针在刻度列表上纵向移动即换档
const dragging = ref(false)
const listEl = ref<HTMLElement | null>(null)

function pickFromEvent(clientY: number) {
  const el = listEl.value
  if (!el) return
  const items = el.querySelectorAll<HTMLElement>('[data-idx]')
  let best: string | null = null
  let bestDist = Infinity
  items.forEach((node) => {
    const rect = node.getBoundingClientRect()
    const center = rect.top + rect.height / 2
    const dist = Math.abs(clientY - center)
    if (dist < bestDist) {
      bestDist = dist
      best = node.dataset.idx ?? null
    }
  })
  if (best && best !== props.currentId) emit('select', best)
}

function onPointerDown(e: PointerEvent) {
  if (props.disabled || props.locked) return
  dragging.value = true
  ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
  pickFromEvent(e.clientY)
}
function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return
  pickFromEvent(e.clientY)
}
function onPointerUp() {
  dragging.value = false
}

function step(dir: 1 | -1) {
  if (props.disabled || props.locked) return
  const target = props.entries[currentIndex.value + dir]
  if (target) emit('select', target.id)
}

const moveClass = computed(() => {
  if (props.moveDelta === null || Math.abs(props.moveDelta) < 1e-9) return ''
  return props.moveDelta > 0 ? 'up' : 'down'
})

// 选中档变化（含换表、加载样例）时把刻度滚动到视窗中央
function scrollActiveIntoView(smooth = true) {
  nextTick(() => {
    const el = listEl.value?.querySelector<HTMLElement>('.tick.active')
    el?.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' })
  })
}
watch(
  () => props.currentId,
  () => scrollActiveIntoView(),
)
watch(
  () => props.entries,
  () => scrollActiveIntoView(false),
  { immediate: true },
)
</script>

<template>
  <div class="dial-block" :class="{ locked, disabled }">
    <div class="dial-name">
      <span>{{ name }}</span>
      <button
        class="lock-btn"
        :class="{ on: locked }"
        :disabled="disabled"
        title="锁定该拨盘"
        @click="emit('toggle-lock')"
      >
        {{ locked ? '🔒 已锁' : '🔓 锁定' }}
      </button>
    </div>

    <div class="dial-readout">{{ current?.label }}</div>

    <div
      class="dial-wheel"
      :class="{ grabbing: dragging }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    >
      <button
        class="wheel-arrow"
        :disabled="disabled || locked || !prev"
        title="上一档（进光更多）"
        @click.stop="step(-1)"
      >▲</button>
      <div ref="listEl" class="wheel-list">
        <button
          v-for="(d, i) in entries"
          :key="d.id"
          class="tick"
          :data-idx="d.id"
          :class="{
            active: d.id === currentId,
            full: d.isFullStop,
            near: Math.abs(i - currentIndex) === 1,
          }"
          :disabled="disabled || locked"
          @click.stop="emit('select', d.id)"
        >
          <span class="tick-label">{{ d.label }}</span>
          <span class="tick-dot" />
        </button>
      </div>
      <button
        class="wheel-arrow"
        :disabled="disabled || locked || !next"
        title="下一档（进光更少）"
        @click.stop="step(1)"
      >▼</button>
    </div>

    <div class="step-hint">
      <template v-if="current && current.stepFromPrev > 0">
        每档改变 <b>{{ formatStops(current.stepFromPrev).replace(' 档', '') }}</b
        >（{{ current.isFullStop ? '整档' : '1/3 中间档' }}）
      </template>
      <template v-else>端点档</template>
    </div>

    <div class="move-flash" :class="moveClass">
      <template v-if="moveDelta !== null && Math.abs(moveDelta) > 1e-9">
        本次 {{ formatStops(moveDelta) }}
      </template>
    </div>
  </div>
</template>

<style scoped>
.dial-block.disabled {
  opacity: 0.55;
}
.dial-wheel {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  user-select: none;
  touch-action: none;
}
.wheel-arrow {
  background: var(--dial-ring);
  border: 1px solid var(--line);
  color: var(--muted);
  border-radius: 6px;
  width: 100%;
  padding: 2px;
  cursor: pointer;
  font-size: 10px;
}
.wheel-arrow:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}
.wheel-list {
  position: relative;
  width: 100%;
  height: 96px;
  overflow-y: auto;
  scroll-behavior: smooth;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.5), transparent 30%, transparent 70%, rgba(0, 0, 0, 0.5));
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 30px 0;
  scrollbar-width: thin;
}
.wheel-list.grabbing {
  scroll-behavior: auto;
}
.tick {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  background: transparent;
  border: none;
  color: var(--muted);
  padding: 2px 10px;
  font-size: 11px;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
}
.tick .tick-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--line);
}
.tick.full .tick-dot {
  width: 8px;
  height: 8px;
  background: var(--accent-2);
}
.tick.near {
  color: var(--text);
}
.tick.active {
  color: var(--accent);
  font-weight: 800;
  font-size: 13px;
  background: rgba(240, 168, 48, 0.12);
}
.tick.active .tick-dot {
  background: var(--accent);
  box-shadow: 0 0 8px var(--accent);
}
.tick:disabled {
  cursor: not-allowed;
}
</style>
