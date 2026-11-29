<script setup lang="ts">
/**
 * 旧木柜拆装练习坊 —— 主界面。
 * 两只虚构样柜，正面/侧面双视图联动选件，规则引擎驱动卡点、队列、重装与草案。
 */
import { computed, ref } from 'vue'
import CabinetView from './components/CabinetView.vue'
import PartDetail from './components/PartDetail.vue'
import StepQueue from './components/StepQueue.vue'
import HistoryPanel from './components/HistoryPanel.vue'
import DraftsPanel from './components/DraftsPanel.vue'
import { useWorkshop } from './composables/useWorkshop'
import { exportStepSheet } from './engine/engine'
import type { ActionKind } from './engine/types'

const ws = useWorkshop()

/** 当前视图上要高亮的卡点：选中部件 + 选定路线时，从评估结果取 blockerIds */
const blockerIds = computed<string[]>(() => {
  if (!ws.selectedPartId.value) return []
  const ev = ws.selectedEvaluation.value
  if (!ev?.routes) return []
  const chosen =
    ev.routes.find((r) => r.routeId === ws.selectedRouteId.value) ??
    ev.routes.find((r) => r.feasible) ??
    ev.routes[0]
  return chosen?.blockerIds ?? []
})

function onTry(kind: ActionKind) {
  if (!ws.selectedPartId.value) return
  ws.tryEvaluate(kind, ws.selectedPartId.value)
}

function onExecute(kind: ActionKind, routeId?: string) {
  if (!ws.selectedPartId.value) return
  ws.execute(kind, ws.selectedPartId.value, routeId)
}

function onEnqueue(kind: ActionKind, routeId?: string) {
  if (!ws.selectedPartId.value) return
  ws.enqueue(kind, ws.selectedPartId.value, routeId)
}

const disassembledCount = computed(
  () => Object.values(ws.partStates).filter((s) => s === 'removed').length,
)

const reassembleReady = computed(() => disassembledCount.value > 0)

// 步骤单导出
const sheetVisible = ref(false)
const sheetText = ref('')
function openSheet() {
  sheetText.value = exportStepSheet(ws.cabinet.value, ws.history, ws.queue)
  sheetVisible.value = true
}
function downloadSheet() {
  const blob = new Blob([sheetText.value], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${ws.cabinet.value.id}-步骤单.md`
  a.click()
  URL.revokeObjectURL(url)
}
async function copySheet() {
  try {
    await navigator.clipboard.writeText(sheetText.value)
  } catch {
    // 剪贴板权限受限时忽略，用户仍可手动复制
  }
}

const KIND_LEGEND = [
  { kind: 'panel', name: '板材' },
  { kind: 'rail', name: '横档' },
  { kind: 'stile', name: '立柱' },
  { kind: 'shelf', name: '层板/抽屉' },
  { kind: 'door', name: '柜门' },
  { kind: 'flap', name: '活动盖' },
]
const KIND_COLOR: Record<string, string> = {
  panel: '#d9b992',
  rail: '#9c6b3f',
  stile: '#8a5a34',
  shelf: '#c8a27a',
  door: '#b58152',
  flap: '#c08f5f',
}
</script>

<template>
  <h1>旧木柜拆装练习坊</h1>
  <p class="subtitle">
    虚构样柜与规则，只练「谁挡住谁、先拆什么」。形状均为示意，不做真实力学。
  </p>

  <div class="toolbar panel">
    <label>
      样柜：
      <select :value="ws.cabinetId.value" @change="ws.selectCabinet(($event.target as HTMLSelectElement).value)">
        <option v-for="c in ws.cabinets" :key="c.id" :value="c.id">{{ c.name }}</option>
      </select>
    </label>
    <span class="muted">{{ ws.cabinet.value.description }}</span>

    <div class="mode-switch" style="margin-left: auto">
      <button
        :class="{ active: ws.mode.value === 'disassemble' }"
        @click="ws.enterDisassemble()"
      >
        拆卸练习
      </button>
      <button
        :class="{ active: ws.mode.value === 'reassemble' }"
        :disabled="!reassembleReady"
        @click="ws.enterReassemble()"
      >
        重装试走
      </button>
    </div>
    <button class="ghost" @click="ws.resetCabinet()">整柜复位</button>
  </div>

  <div v-if="ws.mode.value === 'reassemble'" class="alert info">
    重装试走从<strong>实际拆到的位置</strong>开始（已取出 {{ disassembledCount }} 件）。
    装回一件可能挡住另一件还没装的部件，详情面板会提前预警；执行记录里可以退回任意一步。
    <span v-if="disassembledCount === 0">🎉 所有部件均已装回，重装完成。</span>
  </div>

  <div class="layout">
    <!-- 左：双视图 + 部件详情 -->
    <div style="display: flex; flex-direction: column; gap: 14px; min-width: 0">
      <div class="views-row">
        <CabinetView
          :cabinet="ws.cabinet.value"
          view="front"
          :states="ws.partStates"
          :selected-part-id="ws.selectedPartId.value"
          :blocker-ids="blockerIds"
          @select="ws.selectPart"
        />
        <CabinetView
          :cabinet="ws.cabinet.value"
          view="side"
          :states="ws.partStates"
          :selected-part-id="ws.selectedPartId.value"
          :blocker-ids="blockerIds"
          @select="ws.selectPart"
        />
      </div>

      <div class="panel">
        <div class="legend">
          <span v-for="l in KIND_LEGEND" :key="l.kind">
            <span class="dot" :style="{ background: KIND_COLOR[l.kind] }"></span>{{ l.name }}
          </span>
          <span><span class="dot" style="background: #fff; border-color: #2b5f8a"></span>选中</span>
          <span><span class="dot" style="background: #fff; border-color: #b03a2e"></span>卡点</span>
          <span>虚线=已打开/已取出</span>
        </div>
      </div>

      <div v-if="ws.lastEvaluation.value" class="alert" :class="ws.lastEvaluation.value.ok ? 'ok' : 'bad'">
        <strong>
          {{ ws.lastEvaluation.value.ok ? '✓ ' : '✗ 条件未满足，柜子保持原样：' }}
        </strong>
        {{ ws.lastEvaluation.value.text }}
        <div v-for="(w, i) in ws.lastEvaluation.value.warnings" :key="i" class="alert warn" style="margin-top: 6px">
          {{ w }}
        </div>
      </div>

      <PartDetail
        v-if="ws.selectedPartId.value"
        :cabinet="ws.cabinet.value"
          :part-id="ws.selectedPartId.value"
          :states="ws.partStates"
          :mode="ws.mode.value"
          :selected-route-id="ws.selectedRouteId.value"
          @select-route="ws.selectRoute"
          @try="onTry"
          @execute="onExecute"
          @enqueue="onEnqueue"
        />
      <div v-else class="panel muted">
        在正面或侧视图点任意零件开始练习——两个视图选的是同一个部件，卡点会直接标在对应视图上。
      </div>

      <StepQueue
        :cabinet="ws.cabinet.value"
        :simulation="ws.simulation.value"
        @move="ws.moveStep"
        @remove="ws.removeStep"
        @note="ws.updateNote"
        @select-part="ws.selectPart"
      />
    </div>

    <!-- 右：历史、草案 -->
    <div class="side-col">
      <HistoryPanel
        :history="ws.history"
        :mode="ws.mode.value"
        :disassembled-count="disassembledCount"
        @rollback="(i: number) => ws.rollbackTo(i)"
        @export="openSheet"
      />
      <DraftsPanel
        :drafts="ws.drafts.value"
        @save="ws.saveDraft"
        @load="ws.loadDraft"
        @delete="ws.deleteDraft"
      />
    </div>
  </div>

  <!-- 步骤单导出弹层 -->
  <div
    v-if="sheetVisible"
    style="position: fixed; inset: 0; background: rgba(47, 36, 27, 0.45); display: flex; align-items: center; justify-content: center; z-index: 50"
    @click.self="sheetVisible = false"
  >
    <div class="panel" style="width: min(680px, 92vw); max-height: 84vh; display: flex; flex-direction: column">
      <h2>步骤单预览（打开 / 取出 / 装回已区分，含路线与备注）</h2>
      <textarea
        v-model="sheetText"
        style="flex: 1; min-height: 320px; font-family: ui-monospace, monospace; font-size: 12px"
        readonly
      ></textarea>
      <div style="display: flex; gap: 8px; margin-top: 10px; justify-content: flex-end">
        <button @click="copySheet">复制全文</button>
        <button class="primary" @click="downloadSheet">下载 .md</button>
        <button class="ghost" @click="sheetVisible = false">关闭</button>
      </div>
    </div>
  </div>
</template>
