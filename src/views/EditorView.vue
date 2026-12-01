<script setup lang="ts">
// 单计划编辑视图：曲线 ↔ 时间表双向定位、问题清单跳转、改动影响推演、
// 删除衔接预览与段中插入保温弹窗。
import { computed, nextTick, ref, watch } from 'vue'
import {
  ui,
  state,
  getPlan,
  selectSegment,
  jumpToProblem,
  removeSegment,
  appendSegmentAfter,
  saveDraft,
  undo,
  setView,
  showToast,
} from '../store'
import { compilePlan } from '../engine/schedule'
import { formatClock, formatDuration } from '../lib/clock'
import PlanChart from '../components/PlanChart.vue'
import SegmentTable from '../components/SegmentTable.vue'
import ImpactPanel from '../components/ImpactPanel.vue'
import DeleteReconnectDialog from '../components/DeleteReconnectDialog.vue'
import InsertHoldDialog from '../components/InsertHoldDialog.vue'

const planId = computed<'A' | 'B'>(() => ui.editPlanId)
const plan = computed(() => getPlan(planId.value))
const compiled = computed(() => compilePlan(plan.value))
const planColor = computed(() => (planId.value === 'A' ? 'var(--c-a)' : 'var(--c-b)'))

const pulseId = ref<string | null>(null)
let pulseTimer: ReturnType<typeof setTimeout> | undefined

// 响应「从曲线/对照图跳到问题行」：选中 + 滚动 + 脉冲高亮。
watch(
  () => ui.focusNonce,
  async () => {
    if (ui.focusPlanId !== ui.editPlanId || !ui.focusSegmentId) return
    const id = ui.focusSegmentId
    ui.selectedId = id
    pulseId.value = id
    await nextTick()
    document.getElementById(`seg-row-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    if (pulseTimer) clearTimeout(pulseTimer)
    pulseTimer = setTimeout(() => {
      pulseId.value = null
    }, 3600)
  },
)

function switchPlan(id: 'A' | 'B') {
  ui.editPlanId = id
  ui.selectedId = null
  ui.hoverId = null
  pulseId.value = null
}

const issues = computed(() =>
  [...compiled.value.conflicts].sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1)),
)
const errorCount = computed(() => compiled.value.conflicts.filter((c) => c.severity === 'error').length)

const impactPrev = computed<import('../types').Plan | null>(() =>
  state.lastChange && state.lastChange.planId === planId.value ? state.lastChange.prevPlan : null,
)
const impactEditedId = computed<string | null>(() =>
  state.lastChange && state.lastChange.planId === planId.value ? state.lastChange.segmentId ?? null : null,
)

function onDelete(index: number) {
  const p = plan.value
  // 末段删除没有「前后接不上」的问题，直接删（可撤销）；其余中段给衔接预览。
  if (index >= p.segments.length - 1) {
    const seg = p.segments[index]
    removeSegment(planId.value, index)
    showToast(`已删除第 ${index + 1} 段「${seg?.label || '未命名'}」`, '撤销', () => undo())
  } else {
    ui.deleteDialog = { planId: planId.value, index }
  }
}

function fixFirstConflict() {
  const first = issues.value[0]
  if (first) jumpToProblem(planId.value, first.segmentId)
}
</script>

<template>
  <div class="view">
    <div class="teach-banner">
      <div class="tb-icon">
        <svg class="icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 2c1 4-3 5-3 9a3 3 0 0 0 6 0c0-2-1-3-1-3 2 1 4 3 4 6a6 6 0 0 1-12 0c0-5 5-7 6-12z" />
        </svg>
      </div>
      <div>
        <b>这张温程表想讲清楚一件事：</b>
        改长一段之后，后面为什么有时<b>整体推迟</b>（后续全是「接上一段」的相对段），
        有时却<b>只有这一段变长</b>（后面有「固定钟面」段，多出的时间被锚点前的等待余量吸收；余量吃光就会冲突）。
        建议先看计划 B：它出厂就带着 21:30 冲突，点图上红色三角跳到问题行，把「升至烧成温度」的 75 分钟改成 55 分钟，再按 <span class="kbd">⌘/Ctrl+Z</span> 撤回。
      </div>
    </div>

    <div class="card" style="display: flex; gap: 14px; align-items: center; flex-wrap: wrap">
      <div class="plan-tabs" role="tablist" aria-label="选择计划槽位">
        <button
          class="plan-tab"
          data-plan="A"
          :class="{ active: ui.editPlanId === 'A' }"
          role="tab"
          @click="switchPlan('A')"
        >
          <span class="dot"></span>计划 A · 跨午夜
        </button>
        <button
          class="plan-tab"
          data-plan="B"
          :class="{ active: ui.editPlanId === 'B' }"
          role="tab"
          @click="switchPlan('B')"
        >
          <span class="dot"></span>计划 B · 固定时刻冲突
        </button>
      </div>
      <div class="plan-meta">
        {{ plan.name }} ｜ 起点 {{ formatClock(plan.startClockMin) }}（炉温 {{ plan.startTemp }}℃）｜
        实际结束 <b>{{ formatClock(compiled.endClockMin) }}</b> ｜ 总历时 {{ formatDuration(compiled.totalMin) }}
      </div>
      <span v-if="compiled.valid" class="badge badge-ok">✓ 时间轴闭合 · 可导出</span>
      <span v-else class="badge badge-error">⚠ {{ errorCount }} 处冲突 · 仅草稿</span>
      <div class="spacer"></div>
      <button class="btn" @click="saveDraft(planId)">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
          <path d="M17 21v-8H7v8M7 3v5h8" />
        </svg>
        存为本地草稿
      </button>
      <button class="btn btn-primary" @click="setView('export')">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <path d="M7 10l5 5 5-5M12 15V3" />
        </svg>
        导出时间表
      </button>
    </div>

    <div class="card chart-card">
      <div class="chart-toolbar">
        <h2 class="card-title">
          温程曲线
          <span class="card-sub">点击段/序号定位表格行；悬停查看钟面与温度；点红色冲突标记跳到问题行</span>
        </h2>
        <div class="spacer"></div>
        <div class="chart-legend">
          <span class="legend-item">
            <span class="legend-swatch" :style="{ background: planColor }"></span>{{ plan.name }}
          </span>
          <span class="legend-item"><span class="hatch-swatch"></span>钟面等待余量</span>
          <span class="legend-item" style="color: var(--critical)">▲ 冲突锚点</span>
        </div>
      </div>
      <PlanChart
        :compiled="compiled"
        :plan-color="planColor"
        :selected-id="ui.selectedId"
        :hover-id="ui.hoverId"
        @select="(id) => selectSegment(planId, id)"
        @hover="(id) => (ui.hoverId = id)"
        @problem="(sid) => jumpToProblem(planId, sid)"
      />
    </div>

    <div class="grid-edit">
      <div class="card" style="padding: 14px 14px 12px">
        <div class="card-head" style="padding: 0 4px">
          <h2 class="card-title">分段时间表</h2>
          <span class="card-sub">「按目标时间 / 按每分钟变化量」两种口径可切换；改终点时绿色提示会说明哪项自动跟随</span>
        </div>
        <SegmentTable
          :plan-id="planId"
          :compiled="compiled"
          :selected-id="ui.selectedId"
          :hover-id="ui.hoverId"
          :pulse-id="pulseId"
          @select="(id) => selectSegment(planId, id)"
          @hover="(id) => (ui.hoverId = id ?? null)"
          @delete="onDelete"
          @insert="(sid) => (ui.insertDialog = { planId, segmentId: sid })"
          @append="(i) => appendSegmentAfter(planId, i)"
        />
        <div class="table-foot" style="padding: 0 4px">
          <span class="card-sub">
            💡 每行的 <b>＋</b> 可在段中插入保温并自动拆分、接上当时温度；删除中段会预览 3 种衔接结果后再选择。
            所有修改都可 <span class="kbd">⌘/Ctrl+Z</span> 撤销（同时作用于 A、B 两份对照计划的快照）。
          </span>
        </div>
      </div>

      <div class="side-col">
        <div class="card">
          <div class="card-head" style="margin-bottom: 8px">
            <h3 class="card-title">
              问题清单
              <span class="badge" :class="errorCount ? 'badge-error' : 'badge-ok'">{{ issues.length }}</span>
            </h3>
          </div>
          <div v-if="issues.length" class="issue-list">
            <button
              v-for="c in issues"
              :key="c.id"
              class="issue-item"
              :class="c.severity === 'error' ? 'error' : 'warning'"
              @click="jumpToProblem(planId, c.segmentId)"
            >
              <span class="issue-icon">
                <svg v-if="c.severity === 'error'" class="icon" viewBox="0 0 24 24" fill="none" stroke="var(--critical)" stroke-width="2.2" stroke-linecap="round">
                  <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
                  <path d="M12 9v4M12 17h.01" />
                </svg>
                <svg v-else class="icon" viewBox="0 0 24 24" fill="none" stroke="var(--warning)" stroke-width="2.2" stroke-linecap="round">
                  <circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" />
                </svg>
              </span>
              <span class="issue-text">{{ c.message }}</span>
              <span class="issue-jump">定位行 →</span>
            </button>
          </div>
          <div v-else class="issue-empty">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 6 9 17l-5-5" />
            </svg>
            没有冲突：钟面与温度全部闭合，可以导出正式时间表。
          </div>
          <div v-if="errorCount" style="margin-top: 10px; display: flex; gap: 8px">
            <button class="btn btn-sm btn-primary" @click="fixFirstConflict">跳到第一个问题行</button>
            <button class="btn btn-sm" @click="setView('compare')">去对照视图看影响</button>
          </div>
        </div>

        <ImpactPanel :prev-plan="impactPrev" :current-plan="plan" :edited-id="impactEditedId" />

        <div class="card">
          <h3 class="card-title" style="margin-bottom: 8px">口径速查</h3>
          <ul style="margin: 0; padding-left: 18px; color: var(--ink-2); font-size: 12.5px; display: flex; flex-direction: column; gap: 6px">
            <li><b>按目标时间：</b>填本段分钟数，速率 = 温差 ÷ 时长（自动）。</li>
            <li><b>按每分钟变化量：</b>填 ℃/分，时长 = 温差 ÷ 速率（自动）。</li>
            <li><b>接上一段：</b>前段结束即开始，改动沿链条向后传递。</li>
            <li><b>固定钟面：</b>钉在指定时刻；提前完成则等待吸收，越点则冲突。</li>
          </ul>
        </div>
      </div>
    </div>

    <DeleteReconnectDialog
      v-if="ui.deleteDialog && ui.deleteDialog.planId === planId"
      :plan-id="ui.deleteDialog.planId"
      :index="ui.deleteDialog.index"
    />
    <InsertHoldDialog
      v-if="ui.insertDialog && ui.insertDialog.planId === planId"
      :plan-id="ui.insertDialog.planId"
      :segment-id="ui.insertDialog.segmentId"
    />
  </div>
</template>
