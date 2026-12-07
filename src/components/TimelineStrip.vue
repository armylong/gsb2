<script setup lang="ts">
import { computed } from 'vue'
import type { Gap } from '../core/types'

export interface StripSpan {
  start: number
  end: number
  color: string
  label?: string
  dashed?: boolean
  faded?: boolean
}

const props = defineProps<{
  start: number
  end: number
  spans?: StripSpan[]
  gaps?: Gap[]
  markers?: { at: number; color: string; label?: string; shape?: 'flag' | 'dot' }[]
  playhead?: number | null
  /** Painted frame ticks (absolute times). Only draws when few enough to read. */
  ticks?: number[]
  height?: number
  showAxis?: boolean
}>()

const h = computed(() => props.height ?? 34)
const span = computed(() => Math.max(1e-6, props.end - props.start))

function x(t: number): number {
  return ((t - props.start) / span.value) * 100
}
function width(g: Gap): number {
  return Math.max(0.4, (g.duration / span.value) * 100)
}

const ticks = computed(() => {
  const list = props.ticks ?? []
  if (!list.length) return []
  // Sample when frames would pack tighter than 3px; identity is carried by the
  // numbers, the strip only needs to show WHERE frames exist, not every one.
  const maxTicks = 160
  const stride = Math.max(1, Math.ceil(list.length / maxTicks))
  const out: number[] = []
  for (let i = 0; i < list.length; i += stride) out.push(x(list[i]!))
  return out.filter((v) => v >= -0.2 && v <= 100.2)
})

const markers = computed(() =>
  (props.markers ?? []).map((m) => ({ ...m, x: Math.min(100, Math.max(0, x(m.at))) })),
)
const playheadX = computed(() => (props.playhead === null || props.playhead === undefined ? null : Math.min(100, Math.max(0, x(props.playhead)))))
</script>

<template>
  <div class="strip" :style="{ height: h + 'px' }">
    <div class="track">
      <div
        v-for="(s, i) in spans ?? []"
        :key="'s' + i"
        class="span"
        :class="{ dashed: s.dashed, faded: s.faded }"
        :style="{
          left: x(s.start) + '%',
          width: Math.max(0.3, ((s.end - s.start) / span) * 100) + '%',
          background: s.color,
        }"
      >
        <span v-if="s.label && ((s.end - s.start) / span) * 100 > 18" class="span-label">{{ s.label }}</span>
      </div>
      <div class="ticks" aria-hidden="true">
        <span v-for="(tx, i) in ticks" :key="i" class="tick" :style="{ left: tx + '%' }" />
      </div>
      <div
        v-for="(g, i) in gaps ?? []"
        :key="'g' + i"
        class="gap"
        :style="{ left: x(g.start) + '%', width: width(g) + '%' }"
        :title="`缺帧 ${(g.duration * 1000).toFixed(0)} ms · ${g.skippedFrames || '?'} 帧`"
      />
      <div
        v-for="(m, i) in markers"
        :key="'m' + i"
        class="marker"
        :class="m.shape === 'dot' ? 'dot' : 'flag'"
        :style="{ left: m.x + '%', color: m.color, background: m.shape === 'dot' ? m.color : 'transparent' }"
        :title="m.label"
      />
      <div v-if="playheadX !== null" class="playhead" :style="{ left: playheadX + '%' }" />
    </div>
  </div>
</template>

<style scoped>
.strip { position: relative; width: 100%; }
.track {
  position: absolute; inset: 0;
  background: #101012;
  border: 1px solid var(--hair);
  border-radius: 6px;
  overflow: hidden;
}
.ticks { position: absolute; inset: 0; pointer-events: none; }
.tick { position: absolute; top: 0; bottom: 0; width: 1px; background: rgba(240,239,236,0.16); }
.span {
  position: absolute; top: 3px; bottom: 3px;
  border-radius: 4px;
  opacity: 0.55;
  display: flex; align-items: center;
  overflow: hidden;
  min-width: 1px;
}
.span.dashed {
  opacity: 0.35;
  background-image: repeating-linear-gradient(135deg, transparent 0 4px, rgba(255,255,255,0.22) 4px 5px);
}
.span.faded { opacity: 0.28; }
.span-label { font-size: 10px; color: #fff; padding: 0 5px; white-space: nowrap; font-variant-numeric: tabular-nums; text-shadow: 0 1px 2px rgba(0,0,0,0.6); }
.gap {
  position: absolute; top: 0; bottom: 0;
  background: repeating-linear-gradient(135deg, rgba(208,59,59,0.30) 0 2px, rgba(208,59,59,0.10) 2px 5px);
  border-left: 1px solid rgba(208,59,59,0.55);
  border-right: 1px solid rgba(208,59,59,0.55);
  min-width: 1px;
}
.marker {
  position: absolute; top: 0; width: 2px; height: 100%;
  margin-left: -1px; z-index: 2;
}
.marker.flag {
  width: 7px; margin-left: -3px;
  background: transparent !important;
  border: 0;
  box-shadow: -1px 0 0 0 currentColor;
  clip-path: polygon(0 0, 100% 45%, 0 90%, 0 0);
  filter: saturate(0.4);
}
.marker.dot {
  top: 50%; width: 8px; height: 8px; margin-left: -4px;
  border-radius: 50%; border: 2px solid var(--surface);
  box-sizing: content-box;
  transform: translateY(-50%);
}
.playhead {
  position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px;
  background: var(--ink); box-shadow: 0 0 0 1px rgba(0,0,0,0.4); z-index: 3;
}
</style>
