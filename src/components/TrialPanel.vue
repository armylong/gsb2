<script setup lang="ts">
import { computed } from 'vue'
import { DIMS, DIM_MAP, PAIRING_MAP, SIZE_META, SIZE_ORDER } from '../pattern/catalog'
import { buildTrial, evaluatePair } from '../pattern/check'
import { store, setTrial } from '../store'
import type { SizeId } from '../pattern/types'

const dim = computed(() => DIM_MAP[store.trial.dim])
const dFrom = computed(() => dim.value.values[store.trial.from])
const dTo = computed(() => dim.value.values[store.trial.to])
const lo = computed(() => Math.min(dFrom.value, dTo.value))
const hi = computed(() => Math.max(dFrom.value, dTo.value))

const trial = computed(() => buildTrial(store.dataset[store.trial.from], store.dataset[store.trial.to], store.trial))

const trialPairReport = computed(() =>
  evaluatePair(store.selectedPairId, trial.value.points, trial.value.notchF, store.thresholds),
)

function onDimChange(e: Event): void {
  const key = (e.target as HTMLSelectElement).value as typeof store.trial.dim
  setTrial({ dim: key, value: DIM_MAP[key].values[store.trial.from], enabled: true })
}

function onSizeChange(which: 'from' | 'to', e: Event): void {
  const sid = (e.target as HTMLSelectElement).value as SizeId
  const next = { ...store.trial, [which]: sid }
  const d = DIM_MAP[next.dim]
  const a = d.values[next.from]
  const b = d.values[next.to]
  setTrial({ [which]: sid, value: Math.min(Math.max(next.value, Math.min(a, b)), Math.max(a, b)), enabled: true })
}

function onValueInput(e: Event): void {
  const v = parseFloat((e.target as HTMLInputElement).value)
  if (Number.isFinite(v)) setTrial({ value: v, enabled: true })
}

function onRange(e: Event): void {
  setTrial({ value: parseFloat((e.target as HTMLInputElement).value), enabled: true })
}

const verdictLabel = computed(() => {
  const r = trialPairReport.value
  if (r.overall === 'error') return { text: '试算号该缝边超限/错位', cls: 'tag-error' }
  if (r.overall === 'reserve') return { text: '试算号仍在收褶预留范围', cls: 'tag-reserve' }
  return { text: '试算号该缝边可接', cls: 'tag-ok' }
})
</script>

<template>
  <div>
    <div class="point-hint">
      在两个已有号型之间试填一个尺寸，系统按该尺寸的位置对两套坐标做线性插值，生成一个<strong>临时试算号</strong>（画布上为粉色虚线）。
      试算只用于观察，<strong>不会改写基础号/L/XL 的任何数据</strong>。
    </div>

    <div class="field">
      <label>插值维度</label>
      <div class="select-wrap">
        <select :value="store.trial.dim" @change="onDimChange">
          <option v-for="d in DIMS" :key="d.key" :value="d.key">
            {{ d.label }}（{{ d.values.base }} / {{ d.values.L }} / {{ d.values.XL }} {{ d.unit }}）
          </option>
        </select>
      </div>
    </div>

    <div class="form-row">
      <div class="field">
        <label>小号端</label>
        <div class="select-wrap">
          <select :value="store.trial.from" @change="onSizeChange('from', $event)">
            <option v-for="sid in SIZE_ORDER" :key="sid" :value="sid">
              {{ SIZE_META[sid].name }}（{{ dim.values[sid] }}）
            </option>
          </select>
        </div>
      </div>
      <div class="field">
        <label>大号端</label>
        <div class="select-wrap">
          <select :value="store.trial.to" @change="onSizeChange('to', $event)">
            <option v-for="sid in SIZE_ORDER" :key="sid" :value="sid">
              {{ SIZE_META[sid].name }}（{{ dim.values[sid] }}）
            </option>
          </select>
        </div>
      </div>
    </div>

    <div class="field">
      <label>
        试填{{ dim.label }}：
        <strong style="font-size: 15px; color: var(--pink)">{{ store.trial.value.toFixed(1) }}</strong>
        {{ dim.unit }}
        <span style="color: var(--ink-faint); font-weight: 500">（区间 {{ lo.toFixed(1) }}–{{ hi.toFixed(1) }}）</span>
      </label>
      <input type="range" :min="lo" :max="hi" step="0.1" :value="Math.min(hi, Math.max(lo, store.trial.value))" @input="onRange" />
      <input
        type="number"
        step="0.1"
        :value="store.trial.value"
        style="margin-top: 8px"
        @change="onValueInput"
      />
    </div>

    <div class="meta-grid">
      <div class="meta-box">
        <div class="meta-label">插值权重 w</div>
        <div class="meta-value" style="color: var(--pink)">{{ (trial.w * 100).toFixed(0) }}%</div>
        <div class="meta-sub">w = (试填值−小端)/(大端−小端)</div>
      </div>
      <div class="meta-box">
        <div class="meta-label">试算号{{ dim.label }}</div>
        <div class="meta-value">{{ trial.dimValue.toFixed(1) }}<span style="font-size: 12px"> {{ dim.unit }}</span></div>
        <div class="meta-sub">坐标 = 两端点按 w 线性插值</div>
      </div>
    </div>

    <div class="panel-section">
      <div class="section-title">
        试算号在当前选中缝边「{{ PAIRING_MAP[store.selectedPairId].title }}」上的表现
      </div>
      <div class="meta-grid" style="grid-template-columns: 1fr 1fr">
        <div class="meta-box">
          <div class="meta-label">A 边长</div>
          <div class="meta-value" style="font-size: 16px">{{ trialPairReport.lenA.toFixed(2) }} cm</div>
        </div>
        <div class="meta-box">
          <div class="meta-label">B 边长</div>
          <div class="meta-value" style="font-size: 16px">{{ trialPairReport.lenB.toFixed(2) }} cm</div>
        </div>
      </div>
      <div class="verdict-banner" :class="trialPairReport.overall === 'error' ? 'verdict-error' : trialPairReport.overall === 'reserve' ? 'verdict-reserve' : 'verdict-ok'">
        <span class="v-icon">{{ trialPairReport.overall === 'error' ? '!' : '✓' }}</span>
        <div>
          <span class="pair-tag" :class="verdictLabel.cls">{{ verdictLabel.text }}</span>
          <div style="margin-top: 4px; font-weight: 500">{{ trialPairReport.lengthMessage }}</div>
          <div v-if="trialPairReport.firstMismatchKey" style="margin-top: 2px; font-weight: 500">
            缺口：{{ trialPairReport.firstMismatchKey }} 出现错位
          </div>
        </div>
      </div>
    </div>

    <div class="btn-row">
      <label class="tool-toggle" style="padding: 0">
        <input type="checkbox" :checked="store.trial.enabled" @change="setTrial({ enabled: ($event.target as HTMLInputElement).checked })" />
        在画布显示试算号叠图
      </label>
      <button class="btn btn-ghost btn-sm" @click="setTrial({ enabled: false })">清除试算叠图</button>
    </div>
  </div>
</template>
