<script setup lang="ts">
import { computed } from 'vue'
import type { AdjustProp, LayerMeta, LayerStyle, TransformState } from '../lab/types'

const props = defineProps<{
  meta: LayerMeta
  style: LayerStyle
}>()

const emit = defineEmits<{
  (e: 'patch', id: string, prop: AdjustProp, value: unknown): void
  (e: 'reset-element', id: string): void
}>()

function patch(prop: AdjustProp, value: unknown) {
  emit('patch', props.meta.id, prop, value)
}

const zNumeric = computed({
  get: () => (props.style.zIndex === 'auto' ? 0 : props.style.zIndex),
  set: (v: number) => patch('zIndex', Number.isFinite(v) ? Math.round(v) : 0),
})
const zAuto = computed(() => props.style.zIndex === 'auto')
function toggleZAuto() {
  patch('zIndex', props.style.zIndex === 'auto' ? 0 : 'auto')
}

function onNumber(e: Event) {
  const v = (e.target as HTMLInputElement).value
  if (v === '' ) return
  patch('zIndex', Math.max(-999, Math.min(9999, Number(v))))
}

const opacityPct = computed({
  get: () => Math.round(props.style.opacity * 100),
  set: (v: number) => patch('opacity', Math.max(0.05, Math.min(1, v / 100))),
})

function updateTransform(patchPart: Partial<TransformState>) {
  const next: TransformState = { ...props.style.transform, ...patchPart }
  patch('transform', next)
}

const positions = ['static', 'relative', 'absolute', 'fixed', 'sticky'] as const
const overflows = ['visible', 'hidden', 'auto', 'scroll', 'clip'] as const

const transformSummary = computed(() => {
  const t = props.style.transform
  if (!t.enabled) return 'none'
  const parts: string[] = []
  if (t.tx || t.ty) parts.push(`translate(${t.tx}px, ${t.ty}px)`)
  if (t.scale !== 1) parts.push(`scale(${t.scale})`)
  if (t.rotate) parts.push(`rotate(${t.rotate}deg)`)
  return parts.length ? parts.join(' ') : 'translate(0,0)'
})
</script>

<template>
  <div class="controls">
    <div class="ctrl-head">
      <span class="ctrl-target">
        <i class="dot" :style="{ background: `var(--accent-${meta.accent})` }"></i>
        调整：{{ meta.name }}
      </span>
      <button class="link-btn" type="button" @click="emit('reset-element', meta.id)">重置此元素</button>
    </div>

    <!-- z-index -->
    <div class="ctrl-row">
      <div class="ctrl-label">
        <label>层级 z-index</label>
        <button type="button" class="mini-toggle" :class="{ on: zAuto }" @click="toggleZAuto">
          {{ zAuto ? 'auto（点击给数字）' : '改为 auto' }}
        </button>
      </div>
      <div class="ctrl-inputs">
        <input
          class="num"
          type="number"
          min="-999"
          max="9999"
          :value="zAuto ? 'auto' : style.zIndex"
          :disabled="zAuto"
          @change="onNumber"
        />
        <input
          class="range"
          type="range"
          min="-10"
          max="30"
          step="1"
          v-model.number="zNumeric"
          :disabled="zAuto"
          aria-label="z-index 滑块"
        />
      </div>
      <p class="ctrl-hint">只对定位元素 / flex·grid 子项生效；数值只在<strong>最近层叠上下文</strong>内比较。</p>
    </div>

    <!-- position -->
    <div class="ctrl-row">
      <div class="ctrl-label"><label>定位 position</label></div>
      <div class="seg">
        <button
          v-for="p in positions"
          :key="p"
          type="button"
          class="seg-btn"
          :class="{ active: style.position === p }"
          @click="patch('position', p)"
        >
          {{ p }}
        </button>
      </div>
    </div>

    <!-- opacity -->
    <div class="ctrl-row">
      <div class="ctrl-label">
        <label>透明度 opacity</label>
        <span class="value-badge">{{ style.opacity.toFixed(2) }}</span>
      </div>
      <input class="range full" type="range" min="5" max="100" step="1" v-model.number="opacityPct" />
      <p class="ctrl-hint">小于 1 会让该元素<strong>新建层叠上下文</strong>（哪怕只是 0.99）。</p>
    </div>

    <!-- transform -->
    <div class="ctrl-row">
      <div class="ctrl-label">
        <label>变换 transform</label>
        <label class="switch">
          <input type="checkbox" :checked="style.transform.enabled" @change="updateTransform({ enabled: ($event.target as HTMLInputElement).checked })" />
          <span>{{ style.transform.enabled ? transformSummary : 'none（已关闭）' }}</span>
        </label>
      </div>
      <div v-if="style.transform.enabled" class="tf-grid">
        <label>X <input class="range" type="range" min="-60" max="60" step="2" :value="style.transform.tx" @input="updateTransform({ tx: Number(($event.target as HTMLInputElement).value) })" /><em>{{ style.transform.tx }}px</em></label>
        <label>Y <input class="range" type="range" min="-60" max="60" step="2" :value="style.transform.ty" @input="updateTransform({ ty: Number(($event.target as HTMLInputElement).value) })" /><em>{{ style.transform.ty }}px</em></label>
        <label>缩放 <input class="range" type="range" min="0.8" max="1.3" step="0.01" :value="style.transform.scale" @input="updateTransform({ scale: Number(($event.target as HTMLInputElement).value) })" /><em>{{ style.transform.scale.toFixed(2) }}</em></label>
        <label>旋转 <input class="range" type="range" min="-20" max="20" step="1" :value="style.transform.rotate" @input="updateTransform({ rotate: Number(($event.target as HTMLInputElement).value) })" /><em>{{ style.transform.rotate }}°</em></label>
      </div>
      <p class="ctrl-hint">transform 不是 none 就会<strong>新建层叠上下文</strong>，并立刻移动绘制位置。</p>
    </div>

    <!-- overflow -->
    <div class="ctrl-row">
      <div class="ctrl-label"><label>容器裁切 overflow</label></div>
      <div class="seg wrap">
        <button
          v-for="o in overflows"
          :key="o"
          type="button"
          class="seg-btn"
          :class="{ active: style.overflow === o }"
          @click="patch('overflow', o)"
        >
          {{ o }}
        </button>
      </div>
      <p class="ctrl-hint">非 visible 会裁掉超出 padding box 的后代；它<strong>不改变 z-index 层序</strong>。</p>
    </div>
  </div>
</template>

<style scoped>
.controls { display: flex; flex-direction: column; gap: 14px; }
.ctrl-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ctrl-target { font-size: 13px; font-weight: 700; color: var(--ink); display: inline-flex; align-items: center; gap: 7px; }
.dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
.link-btn { border: 0; background: none; color: var(--brand); font-size: 12px; cursor: pointer; padding: 2px 4px; text-decoration: underline; text-underline-offset: 3px; }
.link-btn:hover { color: var(--brand-dark); }
.ctrl-row { border-top: 1px dashed var(--line); padding-top: 12px; }
.ctrl-label { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
.ctrl-label label { font-size: 12.5px; font-weight: 650; color: var(--ink-soft); }
.mini-toggle { font-size: 11px; border: 1px solid var(--line-strong); background: #fff; border-radius: 999px; padding: 2px 9px; cursor: pointer; color: var(--ink-soft); }
.mini-toggle.on { background: var(--brand-soft); border-color: var(--brand); color: var(--brand-dark); font-weight: 700; }
.value-badge { font-size: 11.5px; font-variant-numeric: tabular-nums; background: var(--bg-soft); border: 1px solid var(--line); border-radius: 6px; padding: 1px 7px; color: var(--ink); font-weight: 700; }
.ctrl-inputs { display: flex; align-items: center; gap: 10px; }
.num { width: 76px; flex: none; padding: 6px 8px; border: 1px solid var(--line-strong); border-radius: 8px; font-size: 13px; font-variant-numeric: tabular-nums; background: #fff; color: var(--ink); }
.num:focus { outline: 2px solid var(--brand-ring); border-color: var(--brand); }
.num:disabled { background: var(--bg-soft); color: var(--ink-faint); }
.range { flex: 1; min-width: 0; accent-color: var(--brand); height: 20px; cursor: pointer; }
.range.full { width: 100%; }
.ctrl-hint { margin: 6px 0 0; font-size: 11.5px; line-height: 1.55; color: var(--ink-faint); }
.ctrl-hint strong { color: var(--warn); font-weight: 700; }
.seg { display: flex; flex-wrap: nowrap; gap: 4px; background: var(--bg-soft); border: 1px solid var(--line); border-radius: 10px; padding: 3px; }
.seg.wrap { flex-wrap: wrap; }
.seg-btn { flex: 1; min-width: 0; border: 0; background: transparent; border-radius: 7px; padding: 6px 4px; font-size: 12px; font-weight: 600; color: var(--ink-soft); cursor: pointer; transition: all .15s; white-space: nowrap; }
.seg-btn:hover { background: #fff; color: var(--ink); }
.seg-btn.active { background: #fff; color: var(--brand-dark); box-shadow: 0 1px 3px rgba(15, 23, 42, .18); font-weight: 800; }
.tf-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 14px; margin-top: 2px; }
.tf-grid label { display: grid; grid-template-columns: 34px 1fr 44px; align-items: center; gap: 6px; font-size: 11.5px; color: var(--ink-soft); font-weight: 600; }
.tf-grid em { font-style: normal; font-variant-numeric: tabular-nums; text-align: right; color: var(--ink-faint); font-size: 11px; }
.switch { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 600; color: var(--ink-soft); cursor: pointer; }
.switch input { accent-color: var(--brand); width: 15px; height: 15px; }
</style>
