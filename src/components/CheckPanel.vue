<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import {
  board,
  assignEdgeGroup,
  toggleForceCheck,
  deleteEdge,
  applyCorrection,
  select,
} from '../core/store'
import { GROUPS, type GroupId } from '../core/types'
import {
  diagnoseAll,
  groupSummary,
  planCorrection,
  round1,
  type CorrectPlan,
  type EdgeCheck,
} from '../core/geometry'

const onlyIssues = ref(false)

const checks = computed(() => diagnoseAll(board.doc))

const severityRank: Record<EdgeCheck['status'], number> = {
  'bad-angle': 0,
  off: 1,
  short: 2,
  vertical: 3,
  ok: 4,
}

const sortedChecks = computed(() => {
  const list = [...checks.value]
  list.sort((a, b) => {
    const ra = a.edge.group ? severityRank[a.status] : 5
    const rb = b.edge.group ? severityRank[b.status] : 5
    if (ra !== rb) return ra - rb
    return (b.angleError ?? 0) - (a.angleError ?? 0)
  })
  if (onlyIssues.value) {
    return list.filter((c) => c.edge.group && c.status !== 'ok' && c.status !== 'vertical')
  }
  return list
})

const summaries = computed(() => ({
  A: groupSummary(board.doc, 'A'),
  B: groupSummary(board.doc, 'B'),
}))

const statusMeta: Record<EdgeCheck['status'], { text: string; cls: string }> = {
  ok: { text: '已对齐', cls: 'st-ok' },
  off: { text: '轻微偏差', cls: 'st-off' },
  'bad-angle': { text: '对不上', cls: 'st-bad' },
  short: { text: '边长过短', cls: 'st-warn' },
  vertical: { text: '不参与收敛', cls: 'st-skip' },
}

function onGroupChange(e: Event, edgeId: string): void {
  const v = (e.target as HTMLSelectElement).value
  assignEdgeGroup(edgeId, v === 'free' ? null : (v as GroupId))
}

function focusEdge(id: string): void {
  select({ kind: 'edge', id })
}

// ---------- 整组修正 ----------

const corrGroup = ref<GroupId>('A')
const pinMode = ref<'none' | 'start' | 'end'>('none')
const preserveShared = ref(true)
/** 行内单独钉端：'a'/'b' = 显式固定；null = 显式两端自由；缺省跟随全局 */
const pinOverrides = reactive<Record<string, 'a' | 'b' | null>>({})
/** 每条边是否纳入本次修正；缺省 = 几何合格性 */
const includedMap = reactive<Record<string, boolean>>({})

const corrChecks = computed(() =>
  checks.value.filter((c) => c.edge.group === corrGroup.value),
)

function isIncluded(c: EdgeCheck): boolean {
  if (c.edge.id in includedMap) return includedMap[c.edge.id]
  return c.eligible
}
function toggleIncluded(c: EdgeCheck): void {
  includedMap[c.edge.id] = !isIncluded(c)
}

function effectivePin(eid: string): 'a' | 'b' | null {
  if (eid in pinOverrides) return pinOverrides[eid]
  if (pinMode.value === 'start') return 'a'
  if (pinMode.value === 'end') return 'b'
  return null
}

function toggleRowPin(c: EdgeCheck, end: 'a' | 'b'): void {
  const eid = c.edge.id
  const cur = effectivePin(eid)
  if (cur === end) {
    // 再次点击同一端：该行改为显式不固定
    pinOverrides[eid] = null
  } else {
    pinOverrides[eid] = end
  }
}

const includedIds = computed(() => corrChecks.value.filter((c) => isIncluded(c)).map((c) => c.edge.id))

const plan = computed<CorrectPlan>(() =>
  planCorrection(board.doc, {
    group: corrGroup.value,
    edgeIds: includedIds.value,
    pin: pinMode.value,
    preserveShared: preserveShared.value,
    pinEnds: pinOverrides,
  }),
)

function apply(): void {
  applyCorrection(plan.value)
}

function edgeLabel(id: string): string {
  return board.doc.edges.find((e) => e.id === id)?.label ?? id
}

function endpointCoord(c: EdgeCheck, which: 'a' | 'b'): string {
  const p = which === 'a' ? c.pa : c.pb
  return `(${round1(p.x)}, ${round1(p.y)})`
}
</script>

<template>
  <section class="panel-card">
    <header class="panel-head">
      <h2>② 透视检查</h2>
      <p>为每条边指定方向组或保留自由线；延长线与消失点的偏差实时计算。</p>
    </header>

    <div class="summary-row">
      <button
        v-for="g in (['A', 'B'] as GroupId[])"
        :key="g"
        class="summary-chip"
        :class="{ active: corrGroup === g }"
        :style="{ '--gcolor': GROUPS[g].color }"
        @click="corrGroup = g"
      >
        <span class="chip-dot" :style="{ background: GROUPS[g].color }" />
        <span>组 {{ g }}</span>
        <strong>{{ summaries[g].bad }}</strong>
        <span class="chip-sub">/ {{ summaries[g].eligible }} 可检</span>
      </button>
      <label class="filter-check">
        <input type="checkbox" v-model="onlyIssues" />
        只看问题
      </label>
    </div>

    <div class="edge-list">
      <div
        v-for="c in sortedChecks"
        :key="c.edge.id"
        class="edge-row"
        :class="{ selected: board.selection?.kind === 'edge' && board.selection.id === c.edge.id }"
        @click="focusEdge(c.edge.id)"
      >
        <div class="edge-row-top">
          <span class="status-badge" :class="statusMeta[c.status].cls">{{ statusMeta[c.status].text }}</span>
          <span class="edge-id">{{ c.edge.id }}</span>
          <span class="edge-label" :title="c.edge.label">{{ c.edge.label ?? '未命名边' }}</span>
          <button
            class="icon-btn danger"
            title="删除这条边（及其孤立角点）"
            @click.stop="deleteEdge(c.edge.id)"
          >×</button>
        </div>

        <div class="edge-row-meta">
          <select
            class="group-select"
            :value="c.edge.group ?? 'free'"
            @click.stop
            @change="onGroupChange($event, c.edge.id)"
          >
            <option value="free">自由线</option>
            <option value="A">方向组 A</option>
            <option value="B">方向组 B</option>
          </select>
          <span class="metric">长 {{ round1(c.length) }}</span>
          <span v-if="c.angleError !== null" class="metric" :class="{ warn: c.angleError > 4 }">
            方向误差 {{ round1(c.angleError) }}°
          </span>
          <span v-if="c.horizonDelta !== null && c.horizonDelta !== undefined" class="metric">
            水平交点 Δ {{ round1(Math.abs(c.horizonDelta)) }}
          </span>
        </div>

        <p class="verdict" :class="`v-${c.status}`">{{ c.verdict }}</p>

        <div v-if="c.edge.group && (c.short || c.nearVertical)" class="check-opt" @click.stop>
          <label class="force-label">
            <input
              type="checkbox"
              :checked="c.edge.forceCheck === true"
              @change="toggleForceCheck(c.edge.id)"
            />
            <span>{{ c.nearVertical ? '近竖直边：确认它仍要参与 A/B 收敛检查' : '短边：方向不稳定，确认仍参与检查' }}</span>
          </label>
        </div>
      </div>
      <p v-if="sortedChecks.length === 0" class="empty-hint">没有符合筛选的边。</p>
    </div>
  </section>

  <section class="panel-card correct-card">
    <header class="panel-head">
      <h2>③ 整组参照修正</h2>
      <p>把组内边沿各自射线对齐到 VP-{{ corrGroup }}；计划会先报告冲突，再应用实际移动。</p>
    </header>

    <div class="corr-group-tabs">
      <button
        v-for="g in (['A', 'B'] as GroupId[])"
        :key="g"
        class="corr-tab"
        :class="{ active: corrGroup === g }"
        :style="{ '--gcolor': GROUPS[g].color }"
        @click="corrGroup = g"
      >
        修正方向组 {{ g }}
      </button>
    </div>

    <div class="opt-block">
      <span class="opt-title">端点策略</span>
      <div class="radio-row">
        <label><input type="radio" v-model="pinMode" value="none" /> 两端自由最小拟合</label>
        <label><input type="radio" v-model="pinMode" value="start" /> 统一固定端①</label>
        <label><input type="radio" v-model="pinMode" value="end" /> 统一固定端②</label>
      </div>
      <label class="check-row strong">
        <input type="checkbox" v-model="preserveShared" />
        <span>保留由两条边共用的角点（锁定度数 ≥ 2 的点）</span>
      </label>
    </div>

    <div class="corr-edge-list">
      <div v-for="c in corrChecks" :key="c.edge.id" class="corr-edge-row">
        <label class="corr-check">
          <input type="checkbox" :checked="isIncluded(c)" @change="toggleIncluded(c)" />
          <span class="corr-edge-name" @click="focusEdge(c.edge.id)">{{ c.edge.id }}</span>
          <span class="corr-edge-tag" :class="statusMeta[c.status].cls">{{ statusMeta[c.status].text }}</span>
        </label>
        <div class="pin-btns">
          <button
            class="pin-btn"
            :class="{ active: effectivePin(c.edge.id) === 'a' }"
            :title="`固定端① ${endpointCoord(c, 'a')}`"
            @click="toggleRowPin(c, 'a')"
          >钉①</button>
          <button
            class="pin-btn"
            :class="{ active: effectivePin(c.edge.id) === 'b' }"
            :title="`固定端② ${endpointCoord(c, 'b')}`"
            @click="toggleRowPin(c, 'b')"
          >钉②</button>
        </div>
      </div>
      <p v-if="corrChecks.length === 0" class="empty-hint">
        组 {{ corrGroup }} 还没有边：先在上方检查列表把边指派给该组。
      </p>
    </div>

    <!-- 计划结果 -->
    <div class="plan-summary" :class="{ 'has-conflict': plan.conflicts.length > 0 }">
      <template v-if="includedIds.length === 0">
        <span>未选择参与修正的边。</span>
      </template>
      <template v-else>
        <span>计划移动 <strong>{{ plan.moves.length }}</strong> 个角点；</span>
        <span v-if="plan.conflicts.length">
          发现 <strong class="conflict-count">{{ plan.conflicts.length }}</strong> 组冲突，
          冲突边保持不动
        </span>
        <span v-else>约束可以一起满足。</span>
      </template>
    </div>

    <ul v-if="plan.moves.length" class="move-list">
      <li v-for="m in plan.moves" :key="m.id">
        角点 <code>{{ m.id }}</code>：({{ round1(m.from.x) }}, {{ round1(m.from.y) }})
        → ({{ round1(m.to.x) }}, {{ round1(m.to.y) }})
      </li>
    </ul>

    <div v-for="(cf, i) in plan.conflicts" :key="'cf' + i" class="conflict-card">
      <div class="conflict-title">⚠ 无法一起满足</div>
      <p>{{ cf.message }}</p>
      <div class="conflict-edges">
        <button v-for="eid in cf.edgeIds" :key="eid" class="conflict-edge-chip" @click="focusEdge(eid)">
          {{ eid }} · {{ edgeLabel(eid) }}
        </button>
      </div>
    </div>

    <div v-for="(col, i) in plan.collateral" :key="'col' + i" class="collateral-card">
      <div class="collateral-title">连带影响</div>
      <p>
        角点 <code>{{ col.pointId }}</code> 同时被组外的边
        <strong>{{ col.edgeIds.join('、') }}</strong> 引用，移动它会改动这些邻边；
        若要保持邻边不动，请勾选「保留共用角点」。
      </p>
    </div>

    <button class="apply-btn" :disabled="plan.moves.length === 0" @click="apply">
      应用修正（{{ plan.moves.length }} 个角点）
    </button>
  </section>
</template>

<style scoped>
.panel-card {
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px 16px 16px;
  margin-bottom: 14px;
}
.panel-head h2 { margin: 0 0 4px; font-size: 15px; color: #0f172a; }
.panel-head p { margin: 0 0 12px; font-size: 12.5px; color: #64748b; line-height: 1.55; }

.summary-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.summary-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  border-radius: 999px;
  padding: 5px 11px;
  font-size: 12.5px;
  color: #334155;
  cursor: pointer;
  transition: all 0.15s;
}
.summary-chip.active {
  border-color: var(--gcolor);
  background: color-mix(in srgb, var(--gcolor) 9%, #fff);
  color: #0f172a;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--gcolor) 18%, transparent);
}
.chip-dot { width: 9px; height: 9px; border-radius: 50%; }
.summary-chip strong { color: var(--gcolor); font-size: 13px; }
.chip-sub { color: #94a3b8; font-size: 11px; }
.filter-check {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: #64748b;
  cursor: pointer;
}
.filter-check input { accent-color: #2563eb; }

.edge-list {
  max-height: 380px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-right: 2px;
}
.edge-row {
  border: 1px solid #e8edf4;
  border-radius: 9px;
  padding: 8px 10px;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
  background: #fff;
}
.edge-row:hover { border-color: #bfd0ea; background: #f8fbff; }
.edge-row.selected { border-color: #2563eb; box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.13); background: #f6f9ff; }
.edge-row-top {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 5px;
}
.status-badge {
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  white-space: nowrap;
}
.st-ok { background: #dcfce7; color: #15803d; }
.st-off { background: #fef3c7; color: #b45309; }
.st-bad { background: #fee2e2; color: #b91c1c; }
.st-warn { background: #ffedd5; color: #c2410c; }
.st-skip { background: #e2e8f0; color: #475569; }
.edge-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: #64748b;
}
.edge-label {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: #1e293b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.icon-btn {
  border: none;
  background: transparent;
  color: #94a3b8;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  padding: 2px 5px;
  border-radius: 6px;
}
.icon-btn:hover { background: #fee2e2; color: #dc2626; }
.edge-row-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}
.group-select {
  font-size: 11.5px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  padding: 3px 6px;
  background: #fff;
  color: #0f172a;
  cursor: pointer;
}
.metric { font-size: 11px; color: #64748b; font-variant-numeric: tabular-nums; }
.metric.warn { color: #dc2626; font-weight: 600; }
.verdict {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: #475569;
}
.verdict.v-bad-angle { color: #b91c1c; }
.verdict.v-off { color: #b45309; }
.verdict.v-short, .verdict.v-vertical { color: #64748b; }
.check-opt { margin-top: 6px; }
.force-label {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 11.5px;
  color: #c2410c;
  cursor: pointer;
  line-height: 1.5;
}
.force-label input { margin-top: 2px; accent-color: #ea580c; }
.empty-hint { font-size: 12.5px; color: #94a3b8; text-align: center; padding: 14px 0; }

.corr-group-tabs { display: flex; gap: 8px; margin-bottom: 12px; }
.corr-tab {
  flex: 1;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  border-radius: 8px;
  padding: 8px;
  font-size: 13px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
  transition: all 0.15s;
}
.corr-tab.active {
  color: var(--gcolor);
  border-color: var(--gcolor);
  background: color-mix(in srgb, var(--gcolor) 8%, #fff);
}
.opt-block {
  background: #f8fafc;
  border: 1px solid #eef2f7;
  border-radius: 9px;
  padding: 10px 12px;
  margin-bottom: 10px;
}
.opt-title { display: block; font-size: 12px; font-weight: 600; color: #334155; margin-bottom: 6px; }
.radio-row { display: flex; flex-direction: column; gap: 5px; margin-bottom: 8px; }
.radio-row label, .check-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: #475569;
  cursor: pointer;
}
.radio-row input, .check-row input { accent-color: #2563eb; width: 14px; height: 14px; }
.check-row.strong { font-weight: 500; }

.corr-edge-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 220px;
  overflow-y: auto;
  margin-bottom: 10px;
}
.corr-edge-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border: 1px solid #e8edf4;
  border-radius: 8px;
  padding: 6px 9px;
  background: #fff;
}
.corr-check { display: flex; align-items: center; gap: 7px; min-width: 0; cursor: pointer; }
.corr-check input { accent-color: #2563eb; }
.corr-edge-name {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  color: #0f172a;
  cursor: pointer;
}
.corr-edge-tag {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
}
.pin-btns { display: flex; gap: 4px; flex: none; }
.pin-btn {
  border: 1px solid #cbd5e1;
  background: #fff;
  color: #64748b;
  border-radius: 6px;
  font-size: 11px;
  padding: 3px 7px;
  cursor: pointer;
}
.pin-btn:hover { border-color: #2563eb; color: #2563eb; }
.pin-btn.active { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }

.plan-summary {
  font-size: 12.5px;
  color: #334155;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  border-radius: 8px;
  padding: 9px 12px;
  margin-bottom: 8px;
}
.plan-summary.has-conflict { background: #fef2f2; border-color: #fecaca; }
.plan-summary strong { color: #15803d; }
.plan-summary .conflict-count { color: #b91c1c; }
.move-list {
  margin: 0 0 8px;
  padding: 8px 12px 8px 26px;
  max-height: 130px;
  overflow-y: auto;
  font-size: 11.5px;
  color: #475569;
  background: #f8fafc;
  border-radius: 8px;
}
.move-list code, .collateral-card code {
  font-family: ui-monospace, monospace;
  background: #e2e8f0;
  padding: 0 4px;
  border-radius: 4px;
  font-size: 11px;
}
.conflict-card {
  border: 1px solid #fca5a5;
  background: #fef2f2;
  border-radius: 9px;
  padding: 10px 12px;
  margin-bottom: 8px;
}
.conflict-title { font-size: 13px; font-weight: 700; color: #b91c1c; margin-bottom: 4px; }
.conflict-card p { margin: 0 0 8px; font-size: 12px; color: #7f1d1d; line-height: 1.6; }
.conflict-edges { display: flex; flex-wrap: wrap; gap: 6px; }
.conflict-edge-chip {
  border: 1px solid #fca5a5;
  background: #fff;
  color: #b91c1c;
  border-radius: 999px;
  font-size: 11.5px;
  padding: 3px 10px;
  cursor: pointer;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.conflict-edge-chip:hover { background: #fee2e2; }
.collateral-card {
  border: 1px solid #fcd34d;
  background: #fffbeb;
  border-radius: 9px;
  padding: 9px 12px;
  margin-bottom: 8px;
}
.collateral-title { font-size: 12.5px; font-weight: 700; color: #92400e; margin-bottom: 3px; }
.collateral-card p { margin: 0; font-size: 12px; color: #78350f; line-height: 1.6; }
.apply-btn {
  width: 100%;
  border: none;
  border-radius: 9px;
  padding: 11px;
  font-size: 14px;
  font-weight: 700;
  color: #fff;
  background: linear-gradient(180deg, #2563eb, #1d4ed8);
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(37, 99, 235, 0.3);
  transition: transform 0.1s, box-shadow 0.15s, opacity 0.15s;
}
.apply-btn:hover:not(:disabled) { box-shadow: 0 6px 18px rgba(37, 99, 235, 0.42); }
.apply-btn:active:not(:disabled) { transform: translateY(1px); }
.apply-btn:disabled { background: #cbd5e1; box-shadow: none; cursor: not-allowed; }
</style>
