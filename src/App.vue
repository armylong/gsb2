<script setup lang="ts">
import { computed, ref } from 'vue'
import type { RuleId } from './types'
import {
  activeBranch,
  activePattern,
  clearSteps,
  frames,
  PATTERNS,
  resetBranch,
  state,
  switchPattern,
  setRule,
  setPreview,
  visibleFrame,
} from './store'
import { RULE_ORDER, RULES } from './domain/colors'
import BranchBar from './components/BranchBar.vue'
import RuleCard from './components/RuleCard.vue'
import PatternCanvas from './components/PatternCanvas.vue'
import Toolbar from './components/Toolbar.vue'
import StepList from './components/StepList.vue'
import RegionPanel from './components/RegionPanel.vue'
import ReorderReport from './components/ReorderReport.vue'
import PrintSheet from './components/PrintSheet.vue'

const confirmSwitch = ref<string | null>(null)

const highlightIds = computed(() =>
  state.lastReorder ? state.lastReorder.changed.map((c: { regionId: string }) => c.regionId) : [],
)

function askSwitch(patternId: string) {
  if (activeBranch.value.steps.length && activeBranch.value.patternId !== patternId) {
    confirmSwitch.value = patternId
  } else {
    switchPattern(patternId)
  }
}

function doSwitch() {
  if (confirmSwitch.value) switchPattern(confirmSwitch.value)
  confirmSwitch.value = null
}

function printSheet() {
  setPreview(null)
  // 等一帧让画布回到最终帧再唤起打印
  requestAnimationFrame(() => window.print())
}
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <h1>蜡染课堂 · 盖蜡与浸染模拟</h1>
      <p class="subtitle">
        在网页上试做盖蜡、去蜡与全布浸染：浸染只改变露着的区域，蜡层保护已经留下的颜色。
      </p>
    </header>

    <BranchBar />

    <main class="app-main">
      <!-- 左：花样 + 操作 -->
      <div class="col col-canvas">
        <div class="pattern-switch">
          <button
            v-for="p in PATTERNS"
            :key="p.id"
            type="button"
            :class="['pattern-tab', { active: activePattern.id === p.id }]"
            @click="askSwitch(p.id)"
          >
            {{ p.name }}
            <small>{{ p.regions.length }} 区</small>
          </button>
          <p class="pattern-desc">{{ activePattern.description }}</p>
        </div>

        <PatternCanvas
          :pattern="activePattern"
          :frame="visibleFrame"
          :selected-ids="state.selectedIds"
          :highlight-ids="highlightIds"
          highlight-class="hl-diff"
        />

        <Toolbar />

        <RuleCard :model-value="activeBranch.ruleId" @update:model-value="setRule" />
      </div>

      <!-- 右：记录 + 选区/溯源 -->
      <div class="col col-side">
        <div class="side-head">
          <label class="rule-select">
            当前映射
            <select :value="activeBranch.ruleId" @change="setRule(($event.target as HTMLSelectElement).value as RuleId)">
              <option v-for="rid in RULE_ORDER" :key="rid" :value="rid">{{ RULES[rid].name }}</option>
            </select>
          </label>
          <div class="side-actions">
            <button type="button" class="mini" :disabled="!activeBranch.steps.length" @click="clearSteps">清空工序</button>
            <button type="button" class="mini" :disabled="!activeBranch.steps.length" @click="resetBranch">重置分支</button>
            <button type="button" class="mini primary" @click="printSheet">打印 / 导出课堂单</button>
          </div>
        </div>

        <div v-if="state.previewStepIndex !== null" class="preview-banner">
          正在预览第 {{ state.previewStepIndex + 1 }} 步之后的样子（新操作会自动回到最新）
          <button type="button" class="link-btn" @click="setPreview(null)">回到最新</button>
        </div>

        <ReorderReport v-if="state.lastReorder" :pattern="activePattern" :report="state.lastReorder" />

        <div class="side-grid">
          <StepList
            :pattern="activePattern"
            :steps="activeBranch.steps"
            :frames="frames"
            :selected-ids="state.selectedIds"
            :preview-step-index="state.previewStepIndex"
          />
          <RegionPanel
            :pattern="activePattern"
            :steps="activeBranch.steps"
            :frames="frames"
            :rule-id="activeBranch.ruleId"
            :selected-ids="state.selectedIds"
          />
        </div>
      </div>
    </main>

    <PrintSheet :branch="activeBranch" :pattern="activePattern" :frames="frames" />

    <!-- 换花样确认 -->
    <div v-if="confirmSwitch" class="modal-mask" @click.self="confirmSwitch = null">
      <div class="modal">
        <h4>切换花样会清空当前分支的工序</h4>
        <p>「{{ activeBranch.name }}」已有 {{ activeBranch.steps.length }} 步记录，区域编号是按花样走的，换花样后这些工序无法保留。确定要换吗？</p>
        <div class="modal-ops">
          <button type="button" class="mini" @click="confirmSwitch = null">再想想</button>
          <button type="button" class="mini danger" @click="doSwitch">确定切换并清空</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style src="./styles.css"></style>
