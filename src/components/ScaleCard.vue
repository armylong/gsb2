<script setup lang="ts">
import { computed } from 'vue'
import {
  state,
  autoRanges,
  scalesResolved,
  overflow,
  setScaleMode,
  setScaleRange,
  lockCurrentScale,
  unlockAllScales,
} from '../core/store'

type AxisKey = 'timeY' | 'xyX' | 'xyY'

const axes: Array<{ key: AxisKey; title: string; desc: string; color: string }> = [
  { key: 'timeY', title: '时间波形 · 纵轴', desc: '两路电压共用', color: '#93a4bd' },
  { key: 'xyX', title: 'XY 图 · 横轴', desc: '通道 1 电压 u₁', color: '#0e8ca3' },
  { key: 'xyY', title: 'XY 图 · 纵轴', desc: '通道 2 电压 u₂', color: '#b97a12' },
]

const lockedCount = computed(() => axes.filter((a) => state.scales[a.key].mode === 'locked').length)

function rangeText(key: AxisKey): string {
  const r = scalesResolved.value[key]
  return `${r.min.toFixed(2)} ~ ${r.max.toFixed(2)} V`
}

function overflowText(key: AxisKey): string {
  const o = overflow.value
  if (key === 'timeY') {
    const parts: string[] = []
    if (o.timeC1) parts.push(`CH1 ${o.timeC1}`)
    if (o.timeC2) parts.push(`CH2 ${o.timeC2}`)
    return parts.length ? `${parts.join(' / ')} 点超出` : ''
  }
  if (key === 'xyX') return o.xyX ? `${o.xyX} 点超出` : ''
  return o.xyY ? `${o.xyY} 点超出` : ''
}
</script>

<template>
  <section class="card">
    <header class="card-head">
      <h2>刻度与裁剪</h2>
      <button class="btn-mini" @click="unlockAllScales">全部自动</button>
    </header>
    <div class="card-body scale-body">
      <div v-for="ax in axes" :key="ax.key" class="axis-row">
        <div class="axis-top">
          <span class="axis-dot" :style="{ background: ax.color }"></span>
          <div class="axis-title">
            <strong>{{ ax.title }}</strong>
            <small>{{ ax.desc }}</small>
          </div>
          <div class="seg">
            <button
              :class="{ on: state.scales[ax.key].mode === 'auto' }"
              @click="setScaleMode(ax.key, 'auto')"
            >
              自动
            </button>
            <button
              :class="{ on: state.scales[ax.key].mode === 'locked' }"
              @click="setScaleMode(ax.key, 'locked')"
            >
              锁定
            </button>
          </div>
        </div>
        <div v-if="state.scales[ax.key].mode === 'locked'" class="lock-fields">
          <label>
            min
            <input
              type="number"
              step="0.1"
              :value="state.scales[ax.key].min"
              @change="setScaleRange(ax.key, 'min', Number(($event.target as HTMLInputElement).value))"
            />
          </label>
          <label>
            max
            <input
              type="number"
              step="0.1"
              :value="state.scales[ax.key].max"
              @change="setScaleRange(ax.key, 'max', Number(($event.target as HTMLInputElement).value))"
            />
          </label>
          <button class="btn-mini capture" @click="lockCurrentScale(ax.key)">取当前范围</button>
        </div>
        <div v-else class="auto-range">
          当前自动范围 <code>{{ rangeText(ax.key) }}</code>
          <button class="btn-mini capture" @click="lockCurrentScale(ax.key)">锁定当前</button>
        </div>
        <div v-if="overflowText(ax.key)" class="overflow-note">
          ⚠ {{ overflowText(ax.key) }}，超出部分按绘图区裁剪，不会贴边连线
        </div>
      </div>

      <label class="switch-row">
        <span>XY 等比例坐标（1 V 两轴等长，椭圆不失真）</span>
        <input type="checkbox" v-model="state.scales.equalAspect" class="switch" />
      </label>
      <p class="scale-tip">
        锁定刻度后再调振幅或偏置：参照虚线不动，当前轨迹超出范围会被裁掉并计数；
        这样才能区分「形状变了」和「中心移动了」。已锁定 {{ lockedCount }}/3 组轴。
      </p>
      <p class="auto-hint">自动范围按当前所有曲线（含参照）留 12% 边距；点「锁定当前」可把此刻刻度固定。</p>
    </div>
  </section>
</template>

<style scoped>
.scale-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.axis-row {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 9px 10px;
  background: rgba(13, 22, 40, 0.5);
}
.axis-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.axis-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  flex: none;
}
.axis-title {
  display: flex;
  flex-direction: column;
  line-height: 1.3;
  min-width: 0;
}
.axis-title strong {
  font-size: 12.5px;
  color: var(--ink-1);
  font-weight: 600;
}
.axis-title small {
  font-size: 10.5px;
  color: var(--ink-3);
}
.seg {
  margin-left: auto;
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 7px;
  overflow: hidden;
  flex: none;
}
.seg button {
  font-size: 11.5px;
  padding: 3px 10px;
  background: var(--field);
  color: var(--ink-3);
  border: none;
  cursor: pointer;
}
.seg button.on {
  background: rgba(122, 162, 247, 0.22);
  color: #c3d4ff;
}
.lock-fields {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  flex-wrap: wrap;
}
.lock-fields label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--ink-3);
  font-family: var(--mono);
}
.lock-fields input {
  width: 72px;
  background: var(--field);
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--ink-1);
  font-family: var(--mono);
  font-size: 12px;
  padding: 3px 6px;
  outline: none;
}
.lock-fields input:focus {
  border-color: #7aa2f7;
}
.capture {
  margin-left: auto;
}
.auto-range {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 7px;
  font-size: 11px;
  color: var(--ink-3);
  flex-wrap: wrap;
}
.auto-range code {
  font-family: var(--mono);
  color: var(--ink-2);
  background: var(--field);
  padding: 1px 6px;
  border-radius: 4px;
}
.overflow-note {
  margin-top: 7px;
  font-size: 11px;
  color: var(--warn);
  line-height: 1.5;
}
.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12.5px;
  color: var(--ink-2);
  cursor: pointer;
  line-height: 1.5;
}
.switch {
  width: 18px;
  height: 18px;
  accent-color: #7aa2f7;
  flex: none;
  cursor: pointer;
}
.scale-tip {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--ink-3);
  border-left: 2px solid rgba(141, 85, 214, 0.6);
  padding-left: 9px;
}
.auto-hint {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--ink-3);
  opacity: 0.85;
}
.btn-mini {
  font-size: 11px;
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--field);
  color: var(--ink-2);
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s;
}
.btn-mini:hover {
  border-color: #7aa2f7;
  color: var(--ink-1);
}
</style>
