<script setup lang="ts">
import { computed } from 'vue'
import type { RuleId } from '../types'
import { activeBranch, state, switchBranch } from '../store'
import { PATTERNS } from '../store'
import { RULES } from '../domain/colors'

const branchList = computed(() => ['A', 'B'].map((id) => state.branches[id]))

function patternName(id: string) {
  return PATTERNS.find((p) => p.id === id)?.name ?? id
}

function ruleName(rid: RuleId) {
  return RULES[rid].name.split('（')[0]
}
</script>

<template>
  <section class="branch-bar">
    <button
      v-for="b in branchList"
      :key="b.id"
      type="button"
      :class="['branch-tab', { active: state.activeBranchId === b.id }]"
      @click="switchBranch(b.id)"
    >
      <strong>{{ b.name }}</strong>
      <span>{{ patternName(b.patternId) }} · {{ ruleName(b.ruleId) }} · {{ b.steps.length }} 步</span>
    </button>
    <p class="branch-tip">两个分支各自保存花样、映射与工序记录，来回切换互不影响（自动存本机浏览器）。</p>
    <span v-if="activeBranch.id" class="current-tag">当前：{{ activeBranch.name }}</span>
  </section>
</template>

<style scoped>
.branch-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.branch-tab {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 6px 16px;
  border-radius: 8px 8px 0 0;
  border: 1.5px solid #c9c0b0;
  border-bottom: none;
  background: #f1ece1;
  cursor: pointer;
  font-size: 12px;
  color: #5c554b;
}
.branch-tab strong {
  font-size: 14px;
  color: #2b2620;
}
.branch-tab.active {
  background: #fffdf7;
  border-color: #0b6bcb;
}
.branch-tip {
  font-size: 11.5px;
  color: #8a8175;
  margin: 0;
}
.current-tag {
  margin-left: auto;
  font-size: 12px;
  color: #0b6bcb;
  font-weight: 700;
}
</style>
