<script setup lang="ts">
// 本地草稿列表（导出视图与草稿抽屉共用）。冲突方案也能存，但明确标注草稿身份。
import { computed } from 'vue'
import { state, loadDraft, deleteDraft } from '../store'
import { compilePlan } from '../engine/schedule'
import { formatClock } from '../lib/clock'

const drafts = computed(() => state.drafts)
</script>

<template>
  <div style="display: flex; flex-direction: column; gap: 10px">
    <div v-if="drafts.length === 0" class="empty-state">
      还没有本地草稿。<br />在编辑页点「存为草稿」，冲突方案也可以先留在这里。
    </div>
    <div v-for="d in drafts" :key="d.id" class="draft-card" :class="{ 'has-conflict': !compilePlan(d.plan).valid }">
      <div class="dc-name">{{ d.name }}</div>
      <div class="dc-meta">
        保存于 {{ new Date(d.savedAt).toLocaleString('zh-CN', { hour12: false }) }} ·
        起点 {{ formatClock(d.plan.startClockMin) }} · 预计结束 {{ formatClock(compilePlan(d.plan).endClockMin) }}
      </div>
      <div>
        <span v-if="compilePlan(d.plan).valid" class="badge badge-ok">✓ 时间轴闭合</span>
        <span v-else class="badge badge-error">⚠ 草稿 · {{ compilePlan(d.plan).conflicts.length }} 处冲突</span>
      </div>
      <div class="draft-actions">
        <button class="btn btn-sm btn-primary" @click="loadDraft(d.id, 'A')">载入到计划 A</button>
        <button class="btn btn-sm" @click="loadDraft(d.id, 'B')">载入到计划 B</button>
        <button class="btn btn-sm btn-danger" @click="deleteDraft(d.id)">删除</button>
      </div>
    </div>
  </div>
</template>
