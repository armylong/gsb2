<script setup lang="ts">
import { computed } from 'vue'
import { state, selectedRef } from '../core/store'
import { normDeg } from '../core/signal'

interface DeltaRow {
  label: string
  unit: string
  refValue: string
  curValue: string
  delta: number
  digits: number
  kind: 'center' | 'shape' | 'freq'
  note: string
}

const rows = computed<DeltaRow[]>(() => {
  const r = selectedRef.value
  if (!r) return []
  const rp = r.params
  const cp = state.params
  const dPhi1 = normDeg(cp.ch1.phaseDeg - rp.ch1.phaseDeg)
  const dPhi2 = normDeg(cp.ch2.phaseDeg - rp.ch2.phaseDeg)
  return [
    {
      label: 'CH1 直流偏移 DC₁（XY 中心 x）',
      unit: 'V',
      refValue: rp.ch1.offset.toFixed(2),
      curValue: cp.ch1.offset.toFixed(2),
      delta: cp.ch1.offset - rp.ch1.offset,
      digits: 2,
      kind: 'center',
      note: '只平移椭圆中心，形状不变',
    },
    {
      label: 'CH2 直流偏移 DC₂（XY 中心 y）',
      unit: 'V',
      refValue: rp.ch2.offset.toFixed(2),
      curValue: cp.ch2.offset.toFixed(2),
      delta: cp.ch2.offset - rp.ch2.offset,
      digits: 2,
      kind: 'center',
      note: '只平移椭圆中心，形状不变',
    },
    {
      label: 'CH1 振幅 A₁（x 半轴尺度）',
      unit: 'V',
      refValue: rp.ch1.amplitude.toFixed(2),
      curValue: cp.ch1.amplitude.toFixed(2),
      delta: cp.ch1.amplitude - rp.ch1.amplitude,
      digits: 2,
      kind: 'shape',
      note: '改变椭圆大小/横向半轴',
    },
    {
      label: 'CH2 振幅 A₂（y 半轴尺度）',
      unit: 'V',
      refValue: rp.ch2.amplitude.toFixed(2),
      curValue: cp.ch2.amplitude.toFixed(2),
      delta: cp.ch2.amplitude - rp.ch2.amplitude,
      digits: 2,
      kind: 'shape',
      note: '改变椭圆大小/纵向半轴',
    },
    {
      label: 'CH1 初始相位 φ₁',
      unit: '°',
      refValue: rp.ch1.phaseDeg.toFixed(0),
      curValue: cp.ch1.phaseDeg.toFixed(0),
      delta: dPhi1,
      digits: 1,
      kind: 'shape',
      note: '改变相对相位与椭圆倾角/胖瘦',
    },
    {
      label: 'CH2 初始相位 φ₂',
      unit: '°',
      refValue: rp.ch2.phaseDeg.toFixed(0),
      curValue: cp.ch2.phaseDeg.toFixed(0),
      delta: dPhi2,
      digits: 1,
      kind: 'shape',
      note: '改变相对相位与椭圆倾角/胖瘦',
    },
    {
      label: 'CH1 频率 f₁',
      unit: 'Hz',
      refValue: rp.ch1.frequency.toFixed(2),
      curValue: cp.ch1.frequency.toFixed(2),
      delta: cp.ch1.frequency - rp.ch1.frequency,
      digits: 2,
      kind: 'freq',
      note: '频率比变化会改变图形种类/闭合方式',
    },
    {
      label: 'CH2 频率 f₂',
      unit: 'Hz',
      refValue: rp.ch2.frequency.toFixed(2),
      curValue: cp.ch2.frequency.toFixed(2),
      delta: cp.ch2.frequency - rp.ch2.frequency,
      digits: 2,
      kind: 'freq',
      note: '频率比变化会改变图形种类/闭合方式',
    },
  ]
})

const centerShift = computed(() => {
  const r = selectedRef.value
  if (!r) return null
  const dx = state.params.ch1.offset - r.params.ch1.offset
  const dy = state.params.ch2.offset - r.params.ch2.offset
  return { dx, dy, mag: Math.hypot(dx, dy) }
})

const verdict = computed<string[]>(() => {
  if (!selectedRef.value) return []
  const out: string[] = []
  const cs = centerShift.value!
  if (Math.abs(cs.dx) > 0.01 || Math.abs(cs.dy) > 0.01) {
    const parts: string[] = []
    if (Math.abs(cs.dx) > 0.01) parts.push(`x 中心${cs.dx > 0 ? '右移' : '左移'} ${Math.abs(cs.dx).toFixed(2)} V`)
    if (Math.abs(cs.dy) > 0.01) parts.push(`y 中心${cs.dy > 0 ? '上移' : '下移'} ${Math.abs(cs.dy).toFixed(2)} V`)
    out.push(`中心移动：${parts.join('、')}（椭圆整体平移，形状本身不变）。`)
  } else {
    out.push('中心未移动：两路直流偏移与参照一致。')
  }
  const shapeChanges = rows.value.filter((r) => r.kind === 'shape' && Math.abs(r.delta) > (r.unit === '°' ? 0.5 : 0.01))
  if (shapeChanges.length) {
    out.push(`形状变化：${shapeChanges.map((r) => `${r.label.split('（')[0].replace('CH', 'CH')} ${r.delta >= 0 ? '+' : ''}${r.delta.toFixed(r.digits)}${r.unit}`).join('；')}。`)
  } else {
    out.push('形状参数（振幅/相位）与参照一致：虚线与实线应基本重合。')
  }
  const freqChanges = rows.value.filter((r) => r.kind === 'freq' && Math.abs(r.delta) > 0.005)
  if (freqChanges.length) {
    out.push(`频率变化：${freqChanges.map((r) => `${r.label.replace('CH', 'CH')} ${r.delta >= 0 ? '+' : ''}${r.delta.toFixed(2)} Hz`).join('；')}，注意图形可能不再是同一闭合曲线。`)
  }
  return out
})

function deltaClass(r: DeltaRow): string {
  const threshold = r.unit === '°' ? 0.5 : r.unit === 'Hz' ? 0.005 : 0.01
  return Math.abs(r.delta) < threshold ? 'same' : r.kind === 'center' ? 'center-delta' : 'shape-delta'
}
</script>

<template>
  <section class="card ref-compare-card">
    <header class="card-head">
      <h2>参照对比 · 形状变化 vs 中心移动</h2>
      <span v-if="selectedRef" class="badge-ref">对照：{{ selectedRef.name }}</span>
    </header>
    <div class="card-body">
      <div v-if="!selectedRef" class="empty">
        还没有参照。在左侧「参照参数」里保存一组当前参数（建议先在自动刻度下调好斜椭圆），
        然后改振幅或直流偏移：紫色虚线是参照，白色实线是当前轨迹。
      </div>
      <template v-else>
        <ul class="verdict">
          <li v-for="(v, i) in verdict" :key="i">{{ v }}</li>
        </ul>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>参数</th>
                <th>参照</th>
                <th>当前</th>
                <th>差值</th>
                <th>影响</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in rows" :key="r.label">
                <td class="label-cell">{{ r.label }}</td>
                <td class="mono dim">{{ r.refValue }} {{ r.unit }}</td>
                <td class="mono">{{ r.curValue }} {{ r.unit }}</td>
                <td class="mono delta" :class="deltaClass(r)">
                  {{ Math.abs(r.delta) < (r.unit === '°' ? 0.5 : r.unit === 'Hz' ? 0.005 : 0.01) ? '—' : `${r.delta >= 0 ? '+' : ''}${r.delta.toFixed(r.digits)} ${r.unit}` }}
                </td>
                <td class="note-cell">
                  <span class="kind-tag" :class="`kind-${r.kind}`">{{ r.kind === 'center' ? '中心' : r.kind === 'shape' ? '形状' : '频率' }}</span>
                  {{ r.note }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="tip">
          想看得更清楚：在「刻度与裁剪」里把三组轴都<strong>锁定当前范围</strong>（或锁定参照时刻的范围），
          之后调 DC 会看到椭圆中心整体平移、调 A/φ 会看到椭圆本身变形；超出刻度的部分按区域裁剪并计数，不会出现贴边直线。
        </p>
      </template>
    </div>
  </section>
</template>

<style scoped>
.ref-compare-card {
  min-width: 0;
}
.badge-ref {
  font-size: 11px;
  font-family: var(--mono);
  color: #d9c6f7;
  background: rgba(141, 85, 214, 0.16);
  border: 1px solid rgba(141, 85, 214, 0.45);
  border-radius: 999px;
  padding: 3px 10px;
}
.empty {
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--ink-3);
  border: 1px dashed var(--border);
  border-radius: 10px;
  padding: 18px 16px;
  text-align: center;
}
.verdict {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.verdict li {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ink-2);
  padding: 8px 12px;
  border-radius: 8px;
  background: rgba(141, 85, 214, 0.08);
  border: 1px solid rgba(141, 85, 214, 0.22);
}
.table-scroll {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: 10px;
}
.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  min-width: 560px;
}
.data-table th {
  text-align: left;
  font-size: 11px;
  font-weight: 600;
  color: var(--ink-3);
  padding: 8px 10px;
  background: rgba(255, 255, 255, 0.03);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.data-table td {
  padding: 7px 10px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.1);
  color: var(--ink-2);
  vertical-align: middle;
}
.data-table tr:last-child td {
  border-bottom: none;
}
.mono {
  font-family: var(--mono);
  white-space: nowrap;
}
.dim {
  color: var(--ink-3);
}
.label-cell {
  color: var(--ink-1);
  font-size: 11.5px;
  white-space: nowrap;
}
.note-cell {
  font-size: 11px;
  color: var(--ink-3);
  line-height: 1.5;
}
.delta.same {
  color: var(--ink-3);
}
.center-delta {
  color: #7dd3fc;
  font-weight: 600;
}
.shape-delta {
  color: #d9c6f7;
  font-weight: 600;
}
.kind-tag {
  display: inline-block;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  margin-right: 5px;
  font-family: var(--mono);
}
.kind-center {
  color: #7dd3fc;
  background: rgba(125, 211, 252, 0.12);
  border: 1px solid rgba(125, 211, 252, 0.35);
}
.kind-shape {
  color: #d9c6f7;
  background: rgba(141, 85, 214, 0.16);
  border: 1px solid rgba(141, 85, 214, 0.4);
}
.kind-freq {
  color: #f0abfc;
  background: rgba(240, 171, 252, 0.1);
  border: 1px solid rgba(240, 171, 252, 0.35);
}
.tip {
  margin: 10px 0 0;
  font-size: 11.5px;
  line-height: 1.75;
  color: var(--ink-3);
}
.tip strong {
  color: var(--ink-2);
}
</style>
