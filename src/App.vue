<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { IssueKind } from './types'
import { ISSUE_LABEL } from './types'
import {
  addCard,
  clearBaseline,
  diff,
  diffSummary,
  issues,
  moveCard,
  removeAsset,
  removeCard,
  resetAll,
  saveBaseline,
  selectCard,
  selectedCard,
  state,
  transcript,
  updateAsset,
  updateCard,
} from './lib/store'
import { exportReadingList, exportStandalone } from './lib/export'
import CourseCardView from './components/CourseCardView.vue'
import TranscriptPanel from './components/TranscriptPanel.vue'
import CardEditor from './components/CardEditor.vue'
import AssetPanel from './components/AssetPanel.vue'

const tab = ref<'check' | 'assets'>('check')
const highlightId = ref<string | null>(null)
let highlightTimer: number | undefined

const issueKinds: IssueKind[] = ['emptyName', 'doubleRead', 'dangling', 'duplicate']

const flatIssues = computed(() =>
  issueKinds.flatMap((k) => issues.value.filter((i) => i.kind === k)),
)

const cardTitles = computed(() => Object.fromEntries(state.cards.map((c) => [c.id, c.title])))

function issuesOf(cardId: string) {
  return issues.value.filter((i) => i.cardIds.includes(cardId))
}

function assetOf(id: string) {
  return state.assets.find((a) => a.id === id)
}

async function focusCard(id: string): Promise<void> {
  if (tab.value !== 'check') tab.value = 'check'
  highlightId.value = id
  selectCard(id)
  await nextTick()
  document
    .querySelector(`[data-card-id="${id}"]`)
    ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  window.clearTimeout(highlightTimer)
  highlightTimer = window.setTimeout(() => (highlightId.value = null), 2400)
}

function openEditor(id: string): void {
  selectCard(id)
}

function onEditorUpdate(id: string, patch: Parameters<typeof updateCard>[1]): void {
  updateCard(id, patch)
}

function onRemoveCard(id: string): void {
  removeCard(id)
}

const baselineRows = computed(() => (state.baseline ? diff.value : transcript.value))
const diffMode = computed(() => state.baseline !== null)

const savedAtText = computed(() =>
  state.baseline ? new Date(state.baseline.savedAt).toLocaleString('zh-CN') : '',
)
</script>

<template>
  <header class="app-header">
    <div>
      <h1>课件图片说明检查台</h1>
      <div class="sub">
        从「图注」和「不看图时听到的文字」两边校对 · 支持键盘走读（<span class="kbd">Tab</span>
        到条目后按 <span class="kbd">Enter</span> 回到原卡片）
      </div>
    </div>
    <div class="header-actions">
      <button class="btn" @click="exportReadingList(state.cards, state.assets)">导出阅读顺序清单 (.txt)</button>
      <button class="btn primary" @click="exportStandalone(state.cards, state.assets)">
        导出独立小样 (.html)
      </button>
      <button class="btn ghost-danger" @click="resetAll">恢复内置练习</button>
    </div>
  </header>

  <div class="tabs" role="tablist" aria-label="工作区切换">
    <button class="tab-btn" role="tab" :aria-selected="tab === 'check'" :class="{ active: tab === 'check' }"
      @click="tab = 'check'">校对工作区</button>
    <button class="tab-btn" role="tab" :aria-selected="tab === 'assets'" :class="{ active: tab === 'assets' }"
      @click="tab = 'assets'">素材库（{{ state.assets.length }}）</button>
  </div>

  <!-- 校对工作区 -->
  <div v-if="tab === 'check'" class="page">
    <div class="issue-bar" role="status" aria-live="polite">
      <template v-for="issue in flatIssues" :key="issue.id">
        <button
          class="issue-chip"
          :class="issue.kind"
          :title="issue.message + '（点击回到相关卡片）'"
          @click="focusCard(issue.cardIds[0])"
        >
          <span style="white-space: nowrap">{{ ISSUE_LABEL[issue.kind as IssueKind] }}</span>
          <span>{{ issue.message }}</span>
        </button>
      </template>
      <span v-if="issues.length === 0" class="issue-ok">✓ 未发现空名称、重复、悬空引用或双读问题</span>
    </div>

    <div class="workspace">
      <!-- 左：原课件 -->
      <section class="panel" aria-label="原课件呈现">
        <div class="panel-head">
          <h2>原课件（{{ state.cards.length }} 张卡片，按页面顺序）</h2>
          <span class="hint">↑↓ 移动即调整阅读顺序</span>
          <button class="btn" style="margin-left: auto" @click="addCard">＋ 新增卡片</button>
        </div>
        <div class="panel-body">
          <CourseCardView
            v-for="(card, i) in state.cards"
            :key="card.id"
            :card="card"
            :asset="assetOf(card.assetId)"
            :issues="issuesOf(card.id)"
            :highlight="highlightId === card.id"
            :index="i"
            :total="state.cards.length"
            @edit="openEditor"
            @move="moveCard"
            @remove="onRemoveCard"
          />
        </div>
      </section>

      <!-- 右：听到的文字 -->
      <section class="panel" aria-label="不看图时听到的文字">
        <div class="panel-head">
          <h2>阅读顺序：不看图时听到的文字</h2>
          <span class="hint">共 {{ transcript.length }} 条，点击任意条目回到来源卡片</span>
        </div>
        <TranscriptPanel :rows="baselineRows" :titles="cardTitles" :diff-mode="diffMode"
          @focus-card="focusCard" />

        <div class="baseline-bar">
          <template v-if="!state.baseline">
            <div style="font-size: 13px; margin-bottom: 8px">
              把当前校对决定保存为参照，之后移动图或说明顺序，可对出哪些文本<b>新增 / 消失 / 挪位</b>。
            </div>
            <button class="btn primary" @click="saveBaseline">保存当前阅读顺序为参照</button>
          </template>
          <template v-else>
            <div style="font-size: 13px">
              参照保存于 {{ savedAtText }}，共 {{ state.baseline.entries.length }} 条：
            </div>
            <div class="baseline-summary">
              <span class="diff-chip added">新增 {{ diffSummary.added }}</span>
              <span class="diff-chip removed">消失 {{ diffSummary.removed }}</span>
              <span class="diff-chip moved">挪位 {{ diffSummary.moved }}</span>
              <span class="diff-chip unchanged">未变 {{ diffSummary.unchanged }}</span>
            </div>
            <div style="display: flex; gap: 8px">
              <button class="btn" @click="saveBaseline">用当前状态重新保存参照</button>
              <button class="btn ghost-danger" @click="clearBaseline">清除参照</button>
            </div>
          </template>
        </div>
      </section>
    </div>
  </div>

  <!-- 素材库 -->
  <AssetPanel
    v-else
    :assets="state.assets"
    :cards="state.cards"
    @update-asset="updateAsset"
    @remove-asset="removeAsset"
    @edit-card="openEditor"
  />

  <CardEditor
    v-if="selectedCard"
    :card="selectedCard"
    :assets="state.assets"
    :cards="state.cards"
    @close="state.selectedCardId = null"
    @update="onEditorUpdate"
    @remove="onRemoveCard"
  />
</template>
