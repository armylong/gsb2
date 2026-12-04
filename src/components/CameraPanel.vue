<script setup lang="ts">
import { computed } from 'vue'
import DialWheel from './DialWheel.vue'
import ExposureMeter from './ExposureMeter.vue'
import SceneView from './SceneView.vue'
import {
  TABLES,
  DIAL_META,
  SAMPLES,
  comboExposure,
  formatStops,
  labelOf,
  type DialType,
  type Suggestion,
} from '../lib/exposure'
import type { ExposureStore, PanelState } from '../lib/store'
import { DIAL_TYPES } from '../lib/store'

const props = defineProps<{
  panel: PanelState
  store: ExposureStore
  suggestions: Suggestion[]
  boundary: { residual: number; boundaries: DialType[] } | null
}>()

const table = computed(() => props.store.tableOf(props.panel))
const exposure = computed(() => comboExposure(props.panel.combo))
const meterDelta = computed(() => exposure.value - props.store.baseline)

const anyLocked = computed(() => DIAL_TYPES.some((t) => props.panel.locks[t]))

const comparison = computed(() => props.store.compareSide(props.panel.id))

function moveDeltaOf(type: DialType): number | null {
  const m = props.panel.lastMove
  if (!m || m.type !== type) return null
  return m.delta
}

function overshootText(c: {
  parts: { type: DialType; delta: number }[]
  total: number
}): string {
  const moved = c.parts.filter((p) => Math.abs(p.delta) > 1e-9)
  if (moved.length === 0) return '两项完全一致。'
  const dominant = [...moved].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0]
  const name = DIAL_META[dominant.type].name
  const dir = dominant.delta > 0 ? '加光' : '减光'
  const opposite = moved.filter((p) => p.delta * dominant.delta < 0)
  if (opposite.length === 0) {
    return `只有${name}向${dir}方向调整，没有在另一边抵消，净效果就是${formatStops(c.total)}。`
  }
  const oppNames = opposite.map((p) => DIAL_META[p.type].name).join('、')
  const over = Math.abs(dominant.delta) > opposite.reduce((s, p) => s + Math.abs(p.delta), 0)
  if (over) {
    return `${name}${dir}补过头（${formatStops(dominant.delta)}），${oppNames}的反向补偿不足以抵消，净偏${formatStops(c.total)}。把${name}回退一档即可接近参照。`
  }
  return `${name}与${oppNames}互相补偿后仍有净偏差${formatStops(c.total)}，可继续微调其中任一项。`
}
</script>

<template>
  <section class="panel" :class="{ 'ref-locked': panel.referenceLocked }">
    <div class="panel-head">
      <div class="panel-title">
        <span class="badge">{{ panel.id }}</span>
        <span>相机 {{ panel.id }}</span>
        <span v-if="panel.referenceLocked" style="color: var(--accent-2); font-size: 12px">参照锁定中</span>
      </div>
      <div class="panel-actions">
        <button
          class="mini-btn"
          :disabled="panel.referenceLocked || panel.history.length === 0"
          @click="store.undo(panel)"
        >↶ 回到上一步</button>
        <button
          class="mini-btn"
          :class="{ primary: panel.referenceLocked }"
          @click="store.toggleReferenceLock(panel)"
        >
          {{ panel.referenceLocked ? '解除参照' : '锁为参照' }}
        </button>
      </div>
    </div>

    <div class="table-switch">
      <button
        v-for="t of Object.values(TABLES)"
        :key="t.id"
        class="table-card"
        :class="{ active: panel.tableId === t.id }"
        :disabled="panel.referenceLocked"
        @click="store.requestTableSwitch(panel, t.id)"
      >
        <b>{{ t.name }}</b>
        <small>{{ t.description }}</small>
      </button>
    </div>

    <div class="dials-row">
      <DialWheel
        v-for="t in DIAL_TYPES"
        :key="t"
        :type="t"
        :name="DIAL_META[t].name"
        :entries="table.dials[t]"
        :current-id="panel.combo[t]"
        :locked="panel.locks[t]"
        :disabled="panel.referenceLocked"
        :move-delta="moveDeltaOf(t)"
        @select="(id) => store.rotateDial(panel, t, id)"
        @toggle-lock="store.toggleLock(panel, t)"
      />
    </div>

    <ExposureMeter :delta="meterDelta" />

    <!-- 锁定后的就近真实组合建议 -->
    <div v-if="anyLocked" class="suggest-box">
      <h4>已锁定拨盘 · 靠近目标曝光的真实有档组合</h4>
      <div
        v-for="(s, i) in suggestions"
        :key="i"
        class="suggest-item"
        :class="{ exact: Math.abs(s.residual) < 1e-9 }"
      >
        <div>
          <div class="suggest-combo">
            <span><em>快门</em> {{ labelOf('shutter', s.combo.shutter) }}</span>
            <span><em>光圈</em> {{ labelOf('aperture', s.combo.aperture) }}</span>
            <span><em>ISO</em> {{ labelOf('iso', s.combo.iso) }}</span>
          </div>
          <div
            class="residual-line"
            :class="{ zero: Math.abs(s.residual) < 1e-9 }"
            style="margin-top: 4px"
          >
            <template v-if="Math.abs(s.residual) < 1e-9">✓ 等量曝光，可精确补齐</template>
            <template v-else>还差 {{ formatStops(s.residual) }}（缺中间档，无法精确）</template>
            <span v-if="s.atBoundary.length" style="margin-left: 6px">
              · 触边：{{ s.atBoundary.map((x) => DIAL_META[x].name).join('、') }}
            </span>
          </div>
        </div>
        <button class="suggest-apply" :disabled="panel.referenceLocked" @click="store.applySuggestion(panel, s)">
          采用
        </button>
      </div>

      <div v-if="boundary" class="residual-line">
        所有自由拨盘顶到边界后仍差 <b>{{ formatStops(boundary.residual) }}</b>
        <span v-if="boundary.boundaries.length">
          （{{ boundary.boundaries.map((x) => DIAL_META[x].name).join('、') }} 已到端点）
        </span>
      </div>
    </div>

    <!-- 参照对比与“补过头”解释 -->
    <div v-if="comparison" class="compare-box">
      <h4 style="margin: 0 0 6px">相对参照相机 {{ comparison.refKey }} 的读数解释</h4>
      <div v-for="p in comparison.parts" :key="p.type" class="compare-row">
        <span>{{ DIAL_META[p.type].name }}：{{ labelOf(p.type, p.refLabel) }} → {{ labelOf(p.type, p.activeLabel) }}</span>
        <b :style="{ color: p.delta > 0 ? 'var(--good)' : p.delta < 0 ? 'var(--bad)' : 'var(--muted)' }">
          {{ formatStops(p.delta) }}
        </b>
      </div>
      <div class="compare-total">
        净曝光差：
        <span :style="{ color: Math.abs(comparison.total) < 1e-9 ? 'var(--good)' : 'var(--warn)' }">
          {{ formatStops(comparison.total) }}
        </span>
      </div>
      <p v-if="Math.abs(comparison.total) > 1e-9" style="margin: 6px 0 0; color: var(--muted)">
        {{ overshootText(comparison) }}
      </p>
      <button
        class="mini-btn"
        style="margin-top: 8px"
        :disabled="panel.referenceLocked || panel.history.length === 0"
        @click="store.undo(panel)"
      >↶ 回到原先的组合</button>
    </div>

    <SceneView :combo="panel.combo" :baseline-exposure="store.baseline" />

    <div style="margin-top: 10px">
      <div style="font-size: 12px; color: var(--muted); margin-bottom: 6px">从内置样例重来（可复现同样结果）：</div>
      <div class="sample-bar" style="margin-bottom: 0">
        <button
          v-for="(s, i) in SAMPLES"
          :key="s.id"
          class="sample-btn"
          :disabled="panel.referenceLocked"
          :title="s.story"
          @click="store.loadSample(panel, i)"
        >{{ s.title }}</button>
      </div>
    </div>
  </section>
</template>
