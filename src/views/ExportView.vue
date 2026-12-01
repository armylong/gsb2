<script setup lang="ts">
// 导出视图：正式时间表只对无 error 冲突的计划开放；
// 冲突方案引导存本地草稿，草稿文本自带「草稿声明」，不会被当作算完的时间表。
import { computed, ref } from 'vue'
import { ui, state, getPlan, saveDraft, setView, jumpToProblem, showToast } from '../store'
import { compilePlan } from '../engine/schedule'
import { buildMarkdown, buildCsv, downloadText, safeFilePart } from '../exporter'
import { formatClock, formatDuration } from '../lib/clock'
import DraftList from '../components/DraftList.vue'

const slot = ref<'A' | 'B'>(ui.editPlanId)
const plan = computed(() => getPlan(slot.value))
const compiled = computed(() => compilePlan(plan.value))
const markdown = computed(() => buildMarkdown(plan.value, compiled.value))
const csv = computed(() => buildCsv(plan.value, compiled.value))

const copied = ref(false)

function exportMarkdown(draft = false) {
  if (!compiled.value.valid && !draft) return
  const suffix = compiled.value.valid ? '温程时间表' : '草稿_含冲突'
  downloadText(`温程表-${safeFilePart(plan.value.name)}-${suffix}.md`, markdown.value, 'text/markdown;charset=utf-8')
  showToast(compiled.value.valid ? '已导出 Markdown 时间表（含实际起止与填写口径）' : '已导出带冲突声明的草稿文本')
}

function exportCsv() {
  if (!compiled.value.valid) return
  // 加 BOM 以便 Excel 正确识别中文
  downloadText(`温程表-${safeFilePart(plan.value.name)}.csv`, '﻿' + csv.value, 'text/csv;charset=utf-8')
  showToast('已导出 CSV 时间表')
}

async function copyMarkdown() {
  try {
    await navigator.clipboard.writeText(markdown.value)
    copied.value = true
    showToast('时间表文本已复制到剪贴板')
    setTimeout(() => (copied.value = false), 1800)
  } catch {
    showToast('复制失败，请手动选择预览文本复制')
  }
}

function goFix() {
  const first = compiled.value.conflicts.find((c) => c.severity === 'error') ?? compiled.value.conflicts[0]
  if (first) jumpToProblem(slot.value, first.segmentId)
  else setView('edit')
}

function openDrafts() {
  ui.draftsOpen = true
}
</script>

<template>
  <div class="view">
    <div class="export-grid">
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">导出时间表</h2>
          <div class="plan-tabs" style="padding: 3px">
            <button class="plan-tab" data-plan="A" :class="{ active: slot === 'A' }" @click="slot = 'A'"><span class="dot"></span>计划 A</button>
            <button class="plan-tab" data-plan="B" :class="{ active: slot === 'B' }" @click="slot = 'B'"><span class="dot"></span>计划 B</button>
          </div>
        </div>

        <div v-if="compiled.valid" class="issue-empty" style="margin-bottom: 12px">
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
          该方案无冲突：实际起止 {{ formatClock(compiled.endClockMin) }}（总历时 {{ formatDuration(compiled.totalMin) }}），
          每段的原始填写口径都会写进导出文件。
        </div>
        <div v-else class="issue-item error" style="cursor: default; margin-bottom: 12px">
          <span class="issue-icon">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="var(--critical)" stroke-width="2.2" stroke-linecap="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" /></svg>
          </span>
          <span class="issue-text">
            该方案有 {{ compiled.conflicts.length }} 处冲突（{{ compiled.conflicts.filter((c) => c.severity === 'error').length }} 处错误），
            <b>不能当作一份算完的时间表导出</b>。可以存为本地草稿保留，或回去修复后再导出。
          </span>
        </div>

        <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px">
          <button class="btn btn-primary" :disabled="!compiled.valid" @click="exportMarkdown(false)">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" /></svg>
            导出 Markdown 正式时间表
          </button>
          <button class="btn" :disabled="!compiled.valid" @click="exportCsv">导出 CSV</button>
          <button class="btn" @click="copyMarkdown">{{ copied ? '✓ 已复制' : '复制文本' }}</button>
          <button v-if="!compiled.valid" class="btn btn-danger" @click="saveDraft(slot)">存为本地草稿</button>
          <button v-if="!compiled.valid" class="btn" @click="goFix">回去修复冲突 →</button>
          <button v-else class="btn" @click="saveDraft(slot)">同时存一份草稿</button>
        </div>

        <p class="card-sub" style="margin: 0 0 6px">导出内容预览（实际起止 + 原始填写口径 + 冲突声明）：</p>
        <pre class="export-preview">{{ markdown }}</pre>
      </div>

      <div style="display: flex; flex-direction: column; gap: 16px">
        <div class="card">
          <div class="card-head">
            <h3 class="card-title">本地草稿箱</h3>
            <span class="badge badge-neutral">{{ state.drafts.length }}</span>
            <div class="spacer"></div>
            <button class="btn btn-sm" @click="openDrafts">打开抽屉</button>
          </div>
          <DraftList />
        </div>

        <div class="card">
          <h3 class="card-title" style="margin-bottom: 8px">导出文件里写了什么</h3>
          <ul style="margin: 0; padding-left: 18px; color: var(--ink-2); font-size: 12.5px; display: flex; flex-direction: column; gap: 7px">
            <li><b>实际起止：</b>每段按编译后的真实钟面列出（含跨日「次日 HH:MM」），以及计划整体起点/结束与总历时。</li>
            <li><b>原来的填写口径：</b>逐段注明是「按目标时间 N 分钟」还是「按每分钟 X ℃」，并给出对应的自动算出值。</li>
            <li><b>锚点与等待：</b>区分「接上一段」与「固定钟面」；锚点前的等待余量单列说明。</li>
            <li><b>草稿身份：</b>含冲突的方案导出文本开头带草稿声明与冲突清单，文件名也标注「草稿_含冲突」。</li>
            <li><b>数据性质：</b>文件开头声明全部为教学假数据、未接设备，不可用于真实烧制。</li>
          </ul>
        </div>
      </div>
    </div>
  </div>
</template>
