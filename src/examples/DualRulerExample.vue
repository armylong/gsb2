<script setup lang="ts">
import { computed, ref } from 'vue'
import ScaleRuler from '../components/ScaleRuler.vue'
import { VOLTAGE_UNITS, findUnit, toBase, toDisplay } from '../lib/units'
import { roundToPrecision, stepForPrecision } from '../lib/math'
import { formatExact, formatWithUnit } from '../lib/format'
import { INSTRUMENT_READINGS, isLogEligible, logRejectionNote } from '../lib/readings'
import type { Orientation, RulerConfig, RulerState } from '../lib/types'

const units = VOLTAGE_UNITS
const unitId = ref('mV')
const precision = ref(2)
const orientation = ref<Orientation>('horizontal')
const reverseLinear = ref(false)
const reverseLog = ref(false)

// 两条尺的「显示范围」以当前单位表达；单位切换时同步换算，保持同一物理范围。
const linearBounds = ref({ min: -20, max: 1600 }) // mV 起手
const logBounds = ref({ min: 0.001, max: 10000 }) // mV 起手（1 µV ~ 10 V）

const state = ref<RulerState>({
  marker: toBase(12, findUnit(units, 'mV')),
  range: { from: toBase(4, findUnit(units, 'mV')), to: toBase(420, findUnit(units, 'mV')) },
})

const unit = computed(() => findUnit(units, unitId.value))

/** 换单位：把以旧单位表达的范围换算到新单位，物理区间保持不变。 */
function onUnitChange(nextId: string) {
  const from = unit.value
  const to = findUnit(units, nextId)
  const convert = (v: number) => (v / from.factor) * to.factor
  linearBounds.value = {
    min: roundToPrecision(convert(linearBounds.value.min), precision.value),
    max: roundToPrecision(convert(linearBounds.value.max), precision.value),
  }
  logBounds.value = {
    min: convert(logBounds.value.min),
    max: convert(logBounds.value.max),
  }
  unitId.value = nextId
}

const linearConfig = computed<RulerConfig>(() => ({
  kind: 'linear',
  min: linearBounds.value.min,
  max: linearBounds.value.max,
  unitId: unitId.value,
  precision: precision.value,
  orientation: orientation.value,
  reversed: reverseLinear.value,
  accent: 'var(--series-1)',
  label: '线性',
}))

const logConfig = computed<RulerConfig>(() => ({
  kind: 'log',
  min: logBounds.value.min,
  max: logBounds.value.max,
  unitId: unitId.value,
  precision: precision.value,
  orientation: orientation.value,
  reversed: reverseLog.value,
  accent: 'var(--series-2)',
  label: '对数',
}))

/** 读数清单的增强视图 */
const readingRows = computed(() =>
  INSTRUMENT_READINGS.map((r) => {
    const eligible = isLogEligible(r)
    const inLog =
      eligible &&
      r.value !== null &&
      r.value >= toBase(logBounds.value.min, unit.value) &&
      r.value <= toBase(logBounds.value.max, unit.value)
    const inLinear =
      r.value !== null &&
      r.value >= toBase(linearBounds.value.min, unit.value) &&
      r.value <= toBase(linearBounds.value.max, unit.value)
    const selected =
      state.value.marker !== null &&
      r.value !== null &&
      Math.abs(r.value - state.value.marker) < stepForPrecision(precision.value) / unit.value.factor / 2
    return { ...r, eligible, inLog, inLinear, selected }
  }),
)

function pickReading(value: number | null) {
  if (value === null) return
  state.value = { ...state.value, marker: value }
}

function clearRange() {
  state.value = { ...state.value, range: null }
}

/** 线性尺默认步长说明（当前观察精度） */
const stepText = computed(() =>
  formatWithUnit(toBase(stepForPrecision(precision.value), unit.value), unit.value, precision.value),
)

const markerExact = computed(() =>
  state.value.marker === null ? '—' : formatExact(state.value.marker, unit.value),
)
const markerRounded = computed(() =>
  state.value.marker === null ? '—' : formatWithUnit(state.value.marker, unit.value, precision.value),
)
const markerDisplayRaw = computed(() =>
  state.value.marker === null ? '—' : String(toDisplay(state.value.marker, unit.value)),
)
</script>

<template>
  <section class="card">
    <h2>样例一 · 两条尺共享同一读数状态</h2>
    <p class="sub">
      拖动任一尺上的标记或区间手柄，另一侧按真实数值高亮；负数、零留在清单里并标注无法进入对数尺的原因。
      方向键按观察精度微调（默认步长 {{ stepText }}），PageUp/PageDown 走 10 倍步长。
    </p>

    <div class="controls" role="group" aria-label="尺面控制">
      <label class="control">
        优先单位
        <select :value="unitId" @change="onUnitChange(($event.target as HTMLSelectElement).value)">
          <option v-for="u in units" :key="u.id" :value="u.id">
            {{ u.symbol }}（{{ u.name }}）
          </option>
        </select>
      </label>
      <label class="control">
        观察精度（小数位）
        <input v-model.number="precision" type="number" min="0" max="6" />
      </label>
      <label class="control">
        方向
        <select v-model="orientation">
          <option value="horizontal">横向</option>
          <option value="vertical">纵向</option>
        </select>
      </label>
      <label class="switch control">
        <input v-model="reverseLinear" type="checkbox" /> 线性尺反向
      </label>
      <label class="switch control">
        <input v-model="reverseLog" type="checkbox" /> 对数尺反向
      </label>
      <button class="btn" type="button" @click="clearRange">清除区间</button>
    </div>

    <div class="controls" style="margin-top: 12px" role="group" aria-label="范围设置">
      <label class="control">
        线性尺范围
        <input v-model.number="linearBounds.min" type="number" :step="stepForPrecision(precision)" />
        <span>–</span>
        <input v-model.number="linearBounds.max" type="number" :step="stepForPrecision(precision)" />
        {{ unit.symbol }}
      </label>
      <label class="control">
        对数尺范围（仅正数）
        <input v-model.number="logBounds.min" type="number" min="0.0000001" step="0.001" />
        <span>–</span>
        <input v-model.number="logBounds.max" type="number" min="0.001" step="1" />
        {{ unit.symbol }}
      </label>
    </div>
  </section>

  <section class="card">
    <div class="ruler-stack" :class="{ vertical: orientation === 'vertical' }">
      <div>
        <div class="ruler-block__title">
          <span class="ruler-block__dot" style="background: var(--series-1)" />
          线性尺
          <span class="ruler-block__meta">
            {{ linearBounds.min }} – {{ linearBounds.max }} {{ unit.symbol }}
          </span>
        </div>
        <ScaleRuler
          :config="linearConfig"
          :units="units"
          v-model="state"
          :thickness="orientation === 'vertical' ? 56 : 64"
        />
      </div>

      <div>
        <div class="ruler-block__title">
          <span class="ruler-block__dot" style="background: var(--series-2)" />
          对数尺（只接收正数）
          <span class="ruler-block__meta">
            {{ logBounds.min }} – {{ logBounds.max }} {{ unit.symbol }}
          </span>
        </div>
        <ScaleRuler
          :config="logConfig"
          :units="units"
          v-model="state"
          :thickness="orientation === 'vertical' ? 56 : 64"
        />
      </div>
    </div>

    <div class="audit" style="margin-top: 18px" aria-live="polite">
      <div>
        当前选中读数：舍入显示 <code>{{ markerRounded }}</code>
        ｜未舍入原值 <code>{{ markerDisplayRaw }} {{ unit.symbol }}</code>
        ｜全精度核对 <code>{{ markerExact }}</code>
      </div>
      <div v-if="state.range">
        选中区间（基准单位 V）：
        <code>[{{ state.range.from.toFixed(9).replace(/\.?0+$/, '') }},
        {{ state.range.to.toFixed(9).replace(/\.?0+$/, '') }}]</code>
        —— 切到对数尺后按真实数值重新高亮，越界端点在尺端提示并显示真实读数。
      </div>
    </div>
  </section>

  <section class="card">
    <h2>虚构仪器读数清单</h2>
    <p class="sub">
      点击任一可用行可把该读数放到两条尺上。不能进入对数尺的记录保留在清单中，并给出原因；
      「尺内」列表示该读数是否落在当前显示范围内。
    </p>
    <table class="readings">
      <thead>
        <tr>
          <th>编号</th>
          <th>通道</th>
          <th>读数（{{ unit.symbol }}）</th>
          <th>线性尺</th>
          <th>对数尺</th>
          <th>不能进对数尺的原因 / 备注</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="row in readingRows"
          :key="row.id"
          :class="{ 'is-selected': row.selected, 'is-outside': row.value === null }"
        >
          <td>{{ row.id }}</td>
          <td>{{ row.channel }}</td>
          <td>
            <button
              v-if="row.value !== null"
              class="btn"
              type="button"
              @click="pickReading(row.value)"
            >
              {{ formatWithUnit(row.value, unit, precision) }}
            </button>
            <span v-else>— 缺失 —</span>
          </td>
          <td>
            <span :class="['badge', row.inLinear ? 'badge--ok' : 'badge--no']">
              {{ row.value === null ? '无值' : row.inLinear ? '尺内' : '超出' }}
            </span>
          </td>
          <td>
            <span :class="['badge', row.eligible ? (row.inLog ? 'badge--ok' : 'badge--no') : 'badge--no']">
              {{ row.eligible ? (row.inLog ? '尺内' : '超出范围') : '拒绝' }}
            </span>
          </td>
          <td>
            <span v-if="!row.eligible">{{ logRejectionNote(row) }}</span>
            <span v-else class="note" style="margin: 0">{{ row.note }}</span>
          </td>
        </tr>
      </tbody>
    </table>
    <p class="note">
      提示：把对数尺范围下限调小（例如 0.000001 {{ unit.symbol }} 以下）可以看到极小正数如何进入对数尺；
      窗口拖窄时部分刻度文字会被自动隐藏，但次刻度线与全部读数仍可通过键盘走到。
    </p>
  </section>
</template>
