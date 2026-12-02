<script setup lang="ts">
import { computed } from 'vue'
import {
  activeParagraph,
  locateAnnotation,
  resolveProposalMarks,
  setPreviewSource,
  setShowReadings,
  state,
} from '../store'
import RubyText from './RubyText.vue'

const current = computed(() => activeParagraph())

const activeProposal = computed(() => {
  const src = state.ui.previewSource
  if (!src.startsWith('proposal:')) return null
  const id = src.slice('proposal:'.length)
  return current.value?.para.proposals.find((p) => p.id === id) ?? null
})

/** 当前预览实际使用的标注：我的标法，或同事建议映射到当前文本后的结果 */
const previewAnnotations = computed(() => {
  const cur = current.value
  if (!cur) return []
  if (activeProposal.value) {
    return resolveProposalMarks(cur.para, activeProposal.value).marks
  }
  return cur.para.annotations
})

const sourceButtons = computed(() => {
  const para = current.value?.para
  if (!para) return []
  return [
    { key: 'mine' as const, label: '我的标法' },
    ...para.proposals.map((p) => ({ key: `proposal:${p.id}` as const, label: `同事 · ${p.author}` })),
  ]
})

function onLocate(annId: string) {
  if (current.value) locateAnnotation(current.value.para.id, annId)
}
</script>

<template>
  <section class="rail-card">
    <div class="rail-card-head">
      <h2 class="rail-card-title"><span class="dot" />排好的读音预览</h2>
      <div class="rail-spacer" />
      <label class="toggle-row" title="显示/隐藏拼音注音">
        <button
          type="button"
          class="toggle-switch"
          :class="{ on: state.ui.showReadings }"
          :aria-pressed="state.ui.showReadings"
          @click="setShowReadings(!state.ui.showReadings)"
        />
        注音
      </label>
    </div>

    <template v-if="current">
      <div class="seg-control" style="margin-bottom:10px">
        <button
          v-for="b in sourceButtons"
          :key="b.key"
          class="seg-btn"
          :class="{ active: state.ui.previewSource === b.key, 'proposal-active': b.key.startsWith('proposal:') }"
          :title="b.label"
          @click="setPreviewSource(b.key)"
        >
          {{ b.label }}
        </button>
      </div>

      <p class="preview-meta">
        当前段落：<b>{{ current.para.label }}</b> · 共 {{ previewAnnotations.length }} 条读音标注。
        左侧改原文时，这里的排好预览会随标注一起跟位刷新，不会清空。
      </p>

      <div class="preview-scope" v-if="activeProposal">
        正在预览同事建议「{{ activeProposal.title }}」（尚未采用）
      </div>

      <RubyText
        :text="current.para.text"
        :annotations="previewAnnotations"
        :show-readings="state.ui.showReadings"
        @locate="onLocate"
      />

      <div v-if="activeProposal" class="preview-source-banner">
        <span>这是同事的另一份标法，可在下方「同事建议」里对比差异并采用。</span>
        <button class="btn btn-sm btn-primary" style="margin-left:auto" @click="setPreviewSource('mine')">返回我的标法</button>
      </div>

      <p class="preview-meta" style="margin-top:10px">
        提示：点预览里的注音可在左栏定位对应文字；跨换行的标注会在换行处自然折行显示。
      </p>
    </template>

    <div v-else class="preview-empty">
      在左侧选择一个段落，<br />这里会显示排好 ruby 注音的预览稿。
    </div>
  </section>
</template>
