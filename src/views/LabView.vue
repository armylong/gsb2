<script setup lang="ts">
import { computed } from 'vue'
import { lab, loadPreset, resetLab, lockReference } from '../state/lab'
import { LAB_PRESETS } from '../data/configs'
import { paneReports } from '../cascade/verify'
import { TRACKED_PROPS } from '../cascade/types'
import PreviewPane from '../components/PreviewPane.vue'
import RuleGroupBoard from '../components/RuleGroupBoard.vue'
import InspectorPanel from '../components/InspectorPanel.vue'

const selfCheck = computed(() => {
  const report = paneReports['lab']
  if (!report) return { checked: 0, ok: 0, bad: 0 }
  let checked = 0
  let ok = 0
  let bad = 0
  for (const nodeId of Object.keys(report)) {
    const nodeReport = report[nodeId]
    for (const prop of TRACKED_PROPS) {
      const r = nodeReport[prop]
      if (r.match === true) {
        checked++
        ok++
      } else if (r.match === false) {
        checked++
        bad++
      }
    }
  }
  return { checked, ok, bad }
})

function goCompareAndLock(): void {
  lockReference()
  lab.tab = 'compare'
}
</script>

<template>
  <div class="lab-view">
    <!-- 场景预设条 -->
    <div class="preset-bar panel">
      <div class="preset-label">
        <span class="preset-icon">🧪</span>
        <div>
          <strong>短规则试验场景</strong>
          <small>切换后载入对应规则组，所有分析与预览同步重算</small>
        </div>
      </div>
      <div class="preset-chips">
        <button
          v-for="p in LAB_PRESETS"
          :key="p.id"
          type="button"
          class="preset-chip"
          :class="{ active: lab.presetId === p.id }"
          :title="p.hint"
          @click="loadPreset(p.id)"
        >
          {{ p.name }}
        </button>
      </div>
      <div class="preset-actions">
        <span
          class="selfcheck"
          :class="selfCheck.bad > 0 ? 'selfcheck-bad' : selfCheck.checked ? 'selfcheck-ok' : ''"
          title="分析引擎逐属性判定 vs getComputedStyle 实测"
        >
          <template v-if="selfCheck.bad > 0">⚠ 引擎/浏览器不一致 {{ selfCheck.bad }} 项</template>
          <template v-else-if="selfCheck.checked">✓ 引擎与浏览器一致 {{ selfCheck.ok }}/{{ selfCheck.checked }} 项</template>
          <template v-else>引擎自检中…</template>
        </span>
        <button type="button" class="btn" @click="resetLab">↺ 恢复初始试验</button>
        <button type="button" class="btn btn-primary" @click="goCompareAndLock">🔒 锁为参照 · 去对照</button>
      </div>
    </div>

    <div class="lab-grid">
      <!-- 左：预览 + 规则组 -->
      <div class="lab-left">
        <section class="preview-card panel">
          <header class="preview-head">
            <div class="preview-head-title">
              <span class="live-dot"></span>
              <h2>实时预览 · 几层嵌套卡片</h2>
            </div>
            <p class="preview-head-hint">
              点击任意一层选中；卡片上的「激活 / 展开」按钮可点开状态。规则由下方配置生成真实样式注入本窗格。
            </p>
          </header>
          <PreviewPane
            pane-id="lab"
            :config="lab.config"
            :selected-id="lab.selectedId"
            :states="lab.states"
            :hovered-id="lab.hoveredId"
            @select="(id) => (lab.selectedId = id)"
            @hover-change="(id) => (lab.hoveredId = id)"
          />
        </section>

        <section class="board-card panel">
          <RuleGroupBoard
            :config="lab.config"
            :selected-id="lab.selectedId"
            :states="lab.states"
            :hovered-id="lab.hoveredId"
          />
        </section>
      </div>

      <!-- 右：检查器 -->
      <div class="lab-right">
        <InspectorPanel
          pane-id="lab"
          :config="lab.config"
          :node-id="lab.selectedId"
          :states="lab.states"
          :hovered-id="lab.hoveredId"
        />
      </div>
    </div>
  </div>
</template>

<style>
.lab-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.preset-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 16px;
  flex-wrap: wrap;
}
.preset-label {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.preset-icon {
  font-size: 22px;
}
.preset-label strong {
  display: block;
  font-size: 13.5px;
}
.preset-label small {
  color: var(--ink-3);
  font-size: 11.5px;
}
.preset-chips {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  flex: 1;
  min-width: 280px;
}
.preset-chip {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--line-strong);
  background: #fff;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink-2);
  transition: all 0.14s ease;
}
.preset-chip:hover {
  border-color: var(--accent);
  color: var(--accent-ink);
}
.preset-chip.active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
  box-shadow: 0 4px 12px -4px rgba(79, 70, 229, 0.55);
}
.preset-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}
.selfcheck {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--ink-3);
  background: #f1f5f9;
  border: 1px solid var(--line);
  padding: 5px 10px;
  border-radius: 999px;
  white-space: nowrap;
}
.selfcheck-ok {
  color: var(--ok);
  background: var(--ok-soft);
  border-color: #a7f3d0;
}
.selfcheck-bad {
  color: var(--bad);
  background: var(--bad-soft);
  border-color: #fecaca;
}
.lab-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(400px, 0.92fr);
  gap: 14px;
  align-items: start;
}
.lab-left {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.lab-right {
  min-width: 0;
  position: sticky;
  top: 76px;
  max-height: calc(100vh - 92px);
  overflow-y: auto;
  padding-right: 2px;
}
.preview-card,
.board-card {
  padding: 14px;
}
.preview-head {
  margin-bottom: 12px;
}
.preview-head-title {
  display: flex;
  align-items: center;
  gap: 8px;
}
.preview-head-title h2 {
  font-size: 15px;
  font-weight: 900;
}
.live-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--ok);
  animation: pulseRing 1.8s infinite;
}
.preview-head-hint {
  font-size: 12px;
  color: var(--ink-3);
  margin-top: 3px;
}
@media (max-width: 1180px) {
  .lab-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .lab-right {
    position: static;
    max-height: none;
    overflow: visible;
  }
}
</style>
