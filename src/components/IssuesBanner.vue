<script setup lang="ts">
import { computed } from 'vue'
import { locateMark, state } from '../core/store'

const errors = computed(() => state.issues.filter((i) => i.severity === 'error'))
const warnings = computed(() => state.issues.filter((i) => i.severity === 'warning'))
</script>

<template>
  <section v-if="state.issues.length" class="issues-banner" role="alert" aria-live="polite">
    <div class="issues-head">
      <span class="issues-icon">⚠</span>
      <div>
        <strong>
          记号配置发现 {{ errors.length }} 个问题{{ warnings.length ? `、${warnings.length} 个提醒` : '' }}
        </strong>
        <p v-if="state.configInvalid && state.expansion">
          本次修改没有生成新展开；下方展开条与走步器仍显示
          <b>上一次有效展开（{{ state.expansion.steps.length }} 个位置）</b>，方便你对照修改。
        </p>
        <p v-else>当前配置无法展开，请按下面指出的具体记号修正。</p>
      </div>
    </div>
    <ul class="issue-list">
      <li v-for="issue in state.issues" :key="issue.key" class="issue-item" :class="issue.severity">
        <span class="issue-dot" :style="{ background: issue.markId ? undefined : '#b45309' }"></span>
        <span class="issue-msg">{{ issue.message }}</span>
        <button
          v-if="issue.markId"
          type="button"
          class="issue-locate"
          @click="locateMark(issue.markId!)"
        >
          定位记号
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.issues-banner {
  border: 1.5px solid #f0b48a;
  background: linear-gradient(180deg, #fff7ed, #ffedd5);
  border-radius: 16px;
  padding: 14px 18px;
  box-shadow: 0 2px 10px rgba(154, 52, 18, 0.08);
}
.issues-head {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.issues-icon {
  font-size: 22px;
  line-height: 1.2;
}
.issues-head strong {
  color: #9a3412;
  font-size: 15px;
}
.issues-head p {
  margin: 3px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: #7c2d12;
}
.issues-head b {
  color: #9a3412;
}
.issue-list {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.issue-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  background: rgba(255, 255, 255, 0.7);
  border: 1px solid #f5d0b0;
  border-radius: 10px;
  padding: 8px 12px;
  font-size: 13px;
  line-height: 1.55;
  color: #5b2a12;
}
.issue-item.warning {
  border-color: #ecd9a8;
  background: rgba(255, 253, 240, 0.8);
}
.issue-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #dc2626;
  margin-top: 6px;
}
.issue-item.warning .issue-dot {
  background: #d97706;
}
.issue-msg {
  flex: 1;
}
.issue-locate {
  flex: none;
  border: 1px solid #d98a5f;
  background: #fff;
  color: #9a3412;
  border-radius: 8px;
  padding: 3px 10px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}
.issue-locate:hover {
  background: #9a3412;
  color: #fff;
}
</style>
