<script setup lang="ts">
import { computed } from 'vue'
import { audition } from '../audio/manager'
import { getClipDef } from '../audio/library'

/** 进度拖动条：读全局位置，拖动时直接写回管理器（暂停态也可拖动对齐标亮） */
const props = withDefaults(defineProps<{ id: string; compact?: boolean }>(), { compact: false })

const def = computed(() => getClipDef(props.id))
const rt = computed(() => audition.runtime(props.id))

function fmt(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const m = Math.floor(seconds / 60)
  const s = seconds - m * 60
  return `${m}:${s.toFixed(1).padStart(4, '0')}`
}

const timeText = computed(() => `${fmt(rt.value.position)} / ${fmt(rt.value.duration)}`)
const ariaValueText = computed(() => `当前位置 ${fmt(rt.value.position)}，总时长 ${fmt(rt.value.duration)}`)
const pct = computed(() => (rt.value.duration > 0 ? Math.min(100, (rt.value.position / rt.value.duration) * 100) : 0))

function onInput(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  audition.seek(props.id, value)
}
</script>

<template>
  <div class="seek" :class="{ 'seek--compact': compact }">
    <span class="seek__time" aria-hidden="true">{{ fmt(rt.position) }}</span>
    <input
      class="seek__input"
      type="range"
      min="0"
      :max="rt.duration || 1"
      step="0.01"
      :value="rt.position"
      :style="{ '--pct': `${pct}%` }"
      :aria-label="`拖动调整「${def.ariaName}」的播放位置`"
      :aria-valuetext="ariaValueText"
      @input="onInput"
    />
    <span class="seek__time seek__time--total" aria-hidden="true">{{ fmt(rt.duration) }}</span>
    <span class="sr-only">{{ timeText }}</span>
  </div>
</template>
