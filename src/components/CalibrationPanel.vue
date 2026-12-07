<script setup lang="ts">
import { computed, ref } from 'vue'
import { state, actions, bundle, issues, previousVersion, activeVersion } from '../store'
import { CLOCK_META, type ClockId, type SampleConfig } from '../lib/types'
import { driftText } from '../lib/sample'
import { formatTime } from '../lib/time'
import TimeInput from './TimeInput.vue'
import VersionCompareDialog from './VersionCompareDialog.vue'

const showCompare = ref(false)
const compareVersionId = ref<string | undefined>(undefined)

/** 被冲突涉及的「钟+组」单元格集合，用于把两项标红。 */
const conflictCells = computed(() => {
  const set = new Set<string>()
  for (const it of issues.value) it.groupIds.forEach((gid) => set.add(`${it.clock}:${gid}`))
  return set
})

const conflictGroupIds = computed(() => new Set(issues.value.flatMap((it) => it.groupIds)))

function cellConflict(clock: ClockId, groupId: string): boolean {
  return conflictCells.value.has(`${clock}:${groupId}`)
}

function openCompare(preferLastGood = false): void {
  if (preferLastGood) {
    const lastGood = [...state.versions].reverse().find((v) => v.consistent)
    compareVersionId.value = lastGood?.id ?? previousVersion.value?.id
  } else {
    compareVersionId.value = previousVersion.value?.id ?? state.versions[0]?.id
  }
  showCompare.value = true
}

// ---- 每钟模型摘要 ----
const modelSummary = computed(() => {
  return (['A', 'B'] as ClockId[]).map((clock) => {
    const m = bundle.value.models[clock]
    const evs = state.events.filter((e) => e.clock === clock)
    let interp = 0
    let extrap = 0
    let none = 0
    for (const e of evs) {
      const k = bundle.value.byEvent.get(e.id)?.kind
      if (k === 'interp') interp++
      else if (k === 'extrap') extrap++
      else none++
    }
    const readings = m.byReading.map((p) => p.reading)
    return {
      clock,
      meta: CLOCK_META[clock],
      rate: m.rate,
      drift: m.dailyDrift,
      rangeText: readings.length ? `${formatTime(Math.min(...readings))} ~ ${formatTime(Math.max(...readings))}` : '—',
      interp,
      extrap,
      none,
      pointCount: m.points.length,
    }
  })
})

// ---- 样例生成参数草稿 ----
const draft = ref<SampleConfig>({ ...state.config })

function regenerateWithDraft(): void {
  if (!window.confirm('按当前参数重新生成样例会覆盖现有校准、人工配对与固定时间线，确定继续？')) return
  actions.generateSampleData({ ...draft.value })
  draft.value = { ...state.config }
}

function randomSeed(): void {
  draft.value.seed = Math.floor(Math.random() * 1_000_000)
}

function demoShift(): void {
  actions.demoShiftCalibration()
}

function demoInversion(): void {
  actions.demoInversion()
  openCompare(true)
}

const versionTime = (ts: number) => new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
</script>

<template>
  <section class="card" aria-label="校准对时录入与换算版本">
    <div class="card-head">
      <div>
        <h2 class="card-title">
          <span class="brand-mark" style="width:26px;height:26px;border-radius:8px;font-size:14px">对</span>
          校准对时值
        </h2>
        <p class="card-sub">同一参考时刻记下的两块钟读数；修改后整条时间线立即按新换算重绘</p>
      </div>
      <div class="spacer"></div>
      <button class="btn btn-primary btn-sm" @click="actions.addGroup()">＋ 新增对时组</button>
    </div>

    <!-- 冲突提示 -->
    <template v-if="issues.length">
      <div v-for="(it, i) in issues" :key="i" class="banner banner-crit" role="alert">
        <span class="banner-icon">⚠</span>
        <div style="flex:1">
          <p><b>时序冲突 · 钟 {{ it.clock }}</b>：{{ it.message }}</p>
          <p class="small muted" style="margin-top:2px">已用红框标出涉及的两项校准；当前换算仍会重绘，可查看上一版可用换算对照。</p>
        </div>
        <button class="btn btn-sm btn-crit" @click="openCompare(true)">查看上一版换算</button>
      </div>
    </template>
    <div v-else class="banner banner-good">
      <span class="banner-icon">✓</span>
      <p>校准时序一致：{{ state.groups.length }} 组对时数据的参考时刻与钟面读数同向递增，换算模型可用。</p>
    </div>

    <!-- 对时组表格 -->
    <div class="table-wrap">
      <table class="data-table calib-table">
        <thead>
          <tr>
            <th style="width:52px">组</th>
            <th>共同参考时刻</th>
            <th><span style="color:var(--series-a)">●</span> 钟 A 读数</th>
            <th><span style="color:var(--series-b)">●</span> 钟 B 读数</th>
            <th style="width:44px"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(g, idx) in state.groups" :key="g.id" :class="{ 'row-conflict': conflictGroupIds.has(g.id) }">
            <td>
              <b class="tnum">#{{ idx + 1 }}</b>
              <div v-if="g.note" class="muted" style="font-size:10.5px;max-width:96px;white-space:normal">{{ g.note }}</div>
            </td>
            <td>
              <TimeInput
                :model-value="g.refTime"
                aria-label="对时组参考时刻"
                @commit="(v) => v !== null && actions.commitGroupRef(g.id, v)"
              />
            </td>
            <td>
              <span v-if="cellConflict('A', g.id)" class="conflict-cell" :title="issues.find(i=>i.clock==='A' && i.groupIds.includes(g.id))?.message">
                <TimeInput
                  :model-value="g.aReading"
                  aria-label="钟A读数"
                  @commit="(v) => actions.commitGroupReading(g.id, 'A', v)"
                />
                <span class="conflict-flag" title="与另一项校准时序倒挂">⚠</span>
              </span>
              <TimeInput
                v-else
                :model-value="g.aReading"
                aria-label="钟A读数"
                @commit="(v) => actions.commitGroupReading(g.id, 'A', v)"
              />
            </td>
            <td>
              <span v-if="cellConflict('B', g.id)" class="conflict-cell" :title="issues.find(i=>i.clock==='B' && i.groupIds.includes(g.id))?.message">
                <TimeInput
                  :model-value="g.bReading"
                  aria-label="钟B读数"
                  @commit="(v) => actions.commitGroupReading(g.id, 'B', v)"
                />
                <span class="conflict-flag">⚠</span>
              </span>
              <TimeInput
                v-else
                :model-value="g.bReading"
                aria-label="钟B读数"
                @commit="(v) => actions.commitGroupReading(g.id, 'B', v)"
              />
            </td>
            <td>
              <button class="icon-btn" aria-label="删除该对时组" title="删除该对时组" @click="actions.removeGroup(g.id)">✕</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 演练按钮 -->
    <div class="row-actions" style="margin:12px 0 4px">
      <button class="btn btn-warn btn-sm" @click="demoShift">演练：把钟 A 末次对时 +30s</button>
      <button class="btn btn-crit btn-sm" @click="demoInversion">演练：录入一组倒挂校准</button>
      <button class="btn btn-sm" @click="openCompare(false)">换算版本对照 / 上一版</button>
    </div>

    <!-- 每钟模型摘要 -->
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px">
      <div v-for="m in modelSummary" :key="m.clock" class="model-box" :style="{ borderColor: `color-mix(in srgb, ${m.meta.colorVar} 35%, var(--grid))` }">
        <div class="model-head">
          <span class="legend-swatch" :style="{ background: m.meta.colorVar }"></span>
          <b>钟 {{ m.clock }} 换算模型</b>
          <span class="badge" :class="m.pointCount >= 2 ? 'badge-good' : 'badge-crit'">
            {{ m.pointCount >= 2 ? '可换算' : '校准不足' }}
          </span>
        </div>
        <div class="inline-kv" style="margin-top:6px">
          <span>走速 <b class="tnum">{{ m.rate !== null ? '×' + m.rate.toFixed(5) : '—' }}</b></span>
          <span>{{ m.drift !== null ? driftText(m.rate!) : '' }}</span>
          <span>校准读数范围 <b class="tnum" style="font-size:11.5px">{{ m.rangeText }}</b></span>
          <span>事件：内插 <b>{{ m.interp }}</b> · 外推 <b style="color:var(--warning-strong)">{{ m.extrap }}</b> · 无法 <b>{{ m.none }}</b></span>
        </div>
      </div>
    </div>

    <!-- 版本历史 -->
    <details class="adv" style="margin-top:12px">
      <summary>校准版本历史（{{ state.versions.length }} 版，当前 v{{ activeVersion?.seq }}）</summary>
      <div class="version-list">
        <div v-for="v in [...state.versions].reverse()" :key="v.id" class="version-item" :class="{ active: v.id === state.activeVersionId }">
          <div class="version-main">
            <b>v{{ v.seq }}</b>
            <span class="small">{{ v.label }}</span>
            <span class="muted small tnum">{{ versionTime(v.createdAt) }}</span>
            <span class="badge" :class="v.consistent ? 'badge-good' : 'badge-crit'">{{ v.consistent ? '无冲突' : '有冲突' }}</span>
          </div>
          <div class="version-actions">
            <button class="btn btn-sm" @click="compareVersionId = v.id; showCompare = true">查看换算</button>
            <button class="btn btn-sm btn-ghost" @click="actions.restoreVersion(v.id)">恢复此版校准</button>
          </div>
        </div>
      </div>
    </details>

    <!-- 虚拟钟参数 / 样例生成 -->
    <details class="adv" style="margin-top:12px">
      <summary>虚拟钟参数与样例生成（需求 1：页面生成参考时间与两块不同走速的钟）</summary>
      <div class="gen-grid">
        <div class="field">
          <label>随机种子（同种子可复现）</label>
          <div style="display:flex;gap:6px">
            <input v-model.number="draft.seed" type="number" style="flex:1" />
            <button class="btn btn-sm" @click="randomSeed">换种子</button>
          </div>
        </div>
        <div class="field">
          <label>钟 A 走速 ×{{ draft.rateA.toFixed(4) }}（0.990–1.010）</label>
          <input v-model.number="draft.rateA" type="range" min="0.99" max="1.01" step="0.0001" />
        </div>
        <div class="field">
          <label>钟 A 开局偏差 {{ draft.offsetA }}s（-60–60）</label>
          <input v-model.number="draft.offsetA" type="range" min="-60" max="60" step="1" />
        </div>
        <div class="field">
          <label>钟 B 走速 ×{{ draft.rateB.toFixed(4) }}（0.990–1.010）</label>
          <input v-model.number="draft.rateB" type="range" min="0.99" max="1.01" step="0.0001" />
        </div>
        <div class="field">
          <label>钟 B 开局偏差 {{ draft.offsetB }}s（-60–60）</label>
          <input v-model.number="draft.offsetB" type="range" min="-60" max="60" step="1" />
        </div>
        <div class="field">
          <label>读数抖动 ±{{ draft.jitter.toFixed(1) }}s</label>
          <input v-model.number="draft.jitter" type="range" min="0" max="2" step="0.1" />
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:12px;margin:12px 0">
        <label class="checkbox-row"><input type="checkbox" v-model="draft.injectMissA" /> 钟 A 漏报</label>
        <label class="checkbox-row"><input type="checkbox" v-model="draft.injectMissB" /> 钟 B 漏报</label>
        <label class="checkbox-row"><input type="checkbox" v-model="draft.injectDupA" /> 钟 A 重复报</label>
        <label class="checkbox-row"><input type="checkbox" v-model="draft.injectDupB" /> 钟 B 重复报</label>
      </div>
      <div class="row-actions">
        <button class="btn btn-primary" @click="regenerateWithDraft">按参数生成示例数据</button>
        <span class="small muted">生成内容含 2 组前后对时、22 个物理信号、校准点外读数与漏报/重复现象；生成后自动给出容差建议配对。</span>
      </div>
    </details>

    <VersionCompareDialog :open="showCompare" :initial-version-id="compareVersionId" @close="showCompare = false" />
  </section>
</template>

<style scoped>
.calib-table .row-conflict td {
  background: color-mix(in srgb, var(--critical) 5%, var(--surface));
}
.conflict-cell {
  position: relative;
  display: inline-flex;
  align-items: center;
  border-radius: 8px;
  box-shadow: 0 0 0 2px var(--critical);
  padding: 2px;
}
.conflict-flag {
  position: absolute;
  top: -9px;
  right: -9px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--critical);
  color: #fff;
  font-size: 10px;
  display: grid;
  place-items: center;
  font-style: normal;
  font-weight: 700;
}
.model-box {
  border: 1px solid var(--grid);
  border-radius: 10px;
  padding: 10px 12px;
  background: var(--surface-2);
}
.model-head {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
}
.version-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
}
.version-item {
  display: flex;
  align-items: center;
  gap: 10px;
  border: 1px solid var(--grid);
  border-radius: 9px;
  padding: 7px 10px;
  flex-wrap: wrap;
}
.version-item.active {
  border-color: var(--series-a);
  background: color-mix(in srgb, var(--series-a) 7%, var(--surface));
}
.version-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 220px;
  flex-wrap: wrap;
}
.version-actions {
  display: flex;
  gap: 6px;
}
</style>
