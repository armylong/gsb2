<script setup lang="ts">
import { computed, ref } from 'vue'
import ScaleRuler from '../components/ScaleRuler.vue'
import { VOLTAGE_UNITS, findUnit, toBase } from '../lib/units'
import { formatExact, formatWithUnit } from '../lib/format'
import { buildShareUrl, parseStateFromQuery } from '../lib/link'
import { roundToPrecision, stepForPrecision } from '../lib/math'
import type { RulerConfig, RulerState } from '../lib/types'

const units = VOLTAGE_UNITS
const validUnitIds = new Set(units.map((u) => u.id))

/* 初始状态优先从链接恢复，保证链接可复用、可分享；非法单位回退默认 */
const restored = parseStateFromQuery(window.location.search)
const unitId = ref(restored.unitId && validUnitIds.has(restored.unitId) ? restored.unitId : 'uV')
const precision = ref(restored.precision ?? 1)
const defaultUnit = findUnit(units, 'uV')
const state = ref<RulerState>({
  marker: restored.marker ?? toBase(0.8, defaultUnit),
  range:
    restored.range ??
    {
      from: toBase(0.4, defaultUnit),
      to: toBase(6, defaultUnit), // 6 µV，故意超出下方对数尺上限以演示越界读数
    },
})

const unit = computed(() => findUnit(units, unitId.value))

const linearConfig = computed<RulerConfig>(() => ({
  kind: 'linear',
  min: -2,
  max: 10,
  unitId: unitId.value,
  precision: precision.value,
  orientation: 'horizontal',
  reversed: false,
  accent: 'var(--series-1)',
  label: '巡检线性',
}))

// 对数尺独立配置：纵向、只接收正数，且上限故意小于区间终点
const logConfig = computed<RulerConfig>(() => ({
  kind: 'log',
  min: 0.1,
  max: 5,
  unitId: unitId.value,
  precision: precision.value,
  orientation: 'vertical',
  reversed: false,
  accent: 'var(--series-2)',
  label: '巡检对数',
}))

/* ---------------- 可复用链接 ---------------- */

const shareUrl = computed(() =>
  buildShareUrl(window.location.origin + window.location.pathname, {
    unitId: unitId.value,
    precision: precision.value,
    marker: state.value.marker,
    range: state.value.range,
  }),
)

const copied = ref(false)
async function copyLink() {
  try {
    await navigator.clipboard.writeText(shareUrl.value)
  } catch {
    // 非安全上下文（如 http 局域网）退回提示手动复制
  }
  copied.value = true
  window.setTimeout(() => (copied.value = false), 1800)
}

/** 把当前状态显式写回地址栏（不刷新页面），链接立即可复制 */
function writeToAddressBar() {
  const url = new URL(window.location.href)
  url.search = shareUrl.value.split('?')[1] ?? ''
  window.history.replaceState(null, '', url.toString())
}

/* ---------------- 精度变化的舍入核对 ---------------- */

const auditRows = computed(() => {
  const values: Array<{ name: string; base: number | null }> = [
    { name: '当前标记', base: state.value.marker },
    { name: '区间起点', base: state.value.range?.from ?? null },
    { name: '区间终点', base: state.value.range?.to ?? null },
  ]
  return values
    .filter((v): v is { name: string; base: number } => v.base !== null)
    .map((v) => {
      const display = v.base * unit.value.factor
      const rounded = roundToPrecision(display, precision.value)
      const delta = rounded - display
      return {
        name: v.name,
        raw: display,
        roundedText: rounded.toFixed(precision.value),
        delta,
        changed: Math.abs(delta) > Number.EPSILON,
        exact: formatExact(v.base, unit.value),
      }
    })
})

const stepText = computed(() =>
  formatWithUnit(toBase(stepForPrecision(precision.value), unit.value), unit.value, precision.value),
)
</script>

<template>
  <section class="card">
    <h2>样例二 · 独立巡检尺 + 可复用链接</h2>
    <p class="sub">
      这是组件的第二个独立使用场景：一条横向线性尺与一条纵向对数尺共享状态。
      优先单位、观察精度、当前标记和选中范围（含越界端点）都会写进链接；把链接发给同事即可还原同一份视图。
      键盘微调步长 {{ stepText }}。
    </p>

    <div class="controls">
      <label class="control">
        优先单位
        <select v-model="unitId" @change="writeToAddressBar">
          <option v-for="u in units" :key="u.id" :value="u.id">
            {{ u.symbol }}（{{ u.name }}）
          </option>
        </select>
      </label>
      <label class="control">
        观察精度（小数位）
        <input v-model.number="precision" type="number" min="0" max="6" @change="writeToAddressBar" />
      </label>
    </div>

    <div class="share-row" style="margin-top: 14px">
      <input :value="shareUrl" readonly aria-label="可复用链接" @focus="($event.target as HTMLInputElement).select()" />
      <button class="btn btn--primary" type="button" @click="copyLink">
        {{ copied ? '已复制 ✓' : '复制链接' }}
      </button>
      <button class="btn" type="button" @click="writeToAddressBar">写入地址栏</button>
    </div>
    <p class="note">链接中的数值全部以基准单位 V 存储，因此对方即使默认单位不同，还原的仍是同一个物理读数。</p>
  </section>

  <section class="card">
    <div style="display: grid; grid-template-columns: 1fr 200px; gap: 24px; align-items: start">
      <div>
        <div class="ruler-block__title">
          <span class="ruler-block__dot" style="background: var(--series-1)" />
          横向线性尺（-2 – 10 {{ unit.symbol }}）
        </div>
        <ScaleRuler :config="linearConfig" :units="units" v-model="state" />
      </div>
      <div>
        <div class="ruler-block__title">
          <span class="ruler-block__dot" style="background: var(--series-2)" />
          纵向对数尺
        </div>
        <ScaleRuler :config="logConfig" :units="units" v-model="state" :thickness="56" />
        <p class="note">对数尺上限 5 {{ unit.symbol }}，区间终点 6 {{ unit.symbol }} 会在尺端以越界提示显示真实读数。</p>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>显示舍入核对</h2>
    <p class="sub">改变上方观察精度后，这里同时列出未舍入原值与按精度舍入后的显示值，可逐项核对差量。</p>
    <table class="readings">
      <thead>
        <tr>
          <th>对象</th>
          <th>未舍入原值（{{ unit.symbol }}）</th>
          <th>精度 {{ precision }} 位显示</th>
          <th>舍入差量</th>
          <th>全精度基准</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in auditRows" :key="row.name" :class="{ 'is-selected': row.changed }">
          <td>{{ row.name }}</td>
          <td><code>{{ row.raw }}</code></td>
          <td><code>{{ row.roundedText }}</code></td>
          <td>
            <span :class="['badge', row.changed ? 'badge--no' : 'badge--ok']">
              {{ row.changed ? (row.delta > 0 ? '+' : '') + row.delta.toFixed(6).replace(/0+$/, '').replace(/\.$/, '') : '无差量' }}
            </span>
          </td>
          <td><code>{{ row.exact }}</code></td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
