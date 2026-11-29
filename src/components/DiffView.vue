<script setup lang="ts">
import { computed, watch, ref } from 'vue'
import { diffBranch } from '../merge/merge'
import { useStore } from '../store'
import type { DiffEntry } from '../merge/types'

const store = useStore()
const ex = store.currentExercise

const sideLabel = computed(() =>
  store.diffSide === 'ours' ? ex.oursLabel : ex.theirsLabel,
)

const entries = computed<DiffEntry[]>(() =>
  diffBranch(
    store.activeDoc.base,
    store.diffSide === 'ours' ? store.activeDoc.ours : store.activeDoc.theirs,
  ),
)

const typeMeta: Record<DiffEntry['type'], { label: string; cls: string }> = {
  unchanged: { label: '未改动', cls: 'diff-unchanged' },
  modified: { label: '已修改', cls: 'diff-modified' },
  added: { label: '新增', cls: 'diff-added' },
  deleted: { label: '删除', cls: 'diff-deleted' },
}

const highlightId = ref<string | null>(null)
let flashTimer: number | undefined
watch(
  () => store.locateTarget,
  (target) => {
    if (!target) return
    highlightId.value = target.paraId
    window.clearTimeout(flashTimer)
    flashTimer = window.setTimeout(() => (highlightId.value = null), 2400)
  },
)
</script>

<template>
  <section class="diff-view">
    <div class="panel-head">
      <div>
        <h2>分支相对共同版本的改动</h2>
        <p class="muted">
          共同版本：{{ ex.baseLabel }}。一侧改了、另一侧没动的段落会在合并时自动进预览。
        </p>
      </div>
      <div class="side-switch">
        <button
          :class="{ active: store.diffSide === 'ours' }"
          @click="store.setDiffSide('ours')"
        >
          {{ ex.oursLabel }}
        </button>
        <button
          :class="{ active: store.diffSide === 'theirs' }"
          @click="store.setDiffSide('theirs')"
        >
          {{ ex.theirsLabel }}
        </button>
      </div>
    </div>

    <p class="current-side">当前查看：<strong>{{ sideLabel }}</strong></p>

    <div class="diff-list">
      <article
        v-for="entry in entries"
        :key="entry.paraId"
        :id="`diff-${entry.paraId}`"
        class="diff-card"
        :class="[typeMeta[entry.type].cls, { flash: highlightId === entry.paraId }]"
      >
        <div class="diff-card-head">
          <span class="para-id">{{ entry.paraId }}</span>
          <span class="diff-badge" :class="typeMeta[entry.type].cls">{{ typeMeta[entry.type].label }}</span>
        </div>

        <div v-if="entry.type === 'unchanged'" class="diff-line">
          <p>{{ entry.side?.text }}</p>
        </div>

        <div v-else-if="entry.type === 'added'" class="diff-line diff-line-added">
          <p>{{ entry.side?.text }}</p>
        </div>

        <div v-else-if="entry.type === 'deleted'" class="diff-line diff-line-deleted">
          <p class="struck">{{ entry.base?.text }}</p>
        </div>

        <div v-else class="diff-pair">
          <div class="diff-cell diff-cell-base">
            <span class="cell-tag">共同版本</span>
            <p class="struck">{{ entry.base?.text }}</p>
          </div>
          <div class="diff-arrow">→</div>
          <div class="diff-cell diff-cell-side">
            <span class="cell-tag">{{ sideLabel }}</span>
            <p>{{ entry.side?.text }}</p>
          </div>
        </div>
      </article>
    </div>

    <div class="bottom-actions">
      <button class="btn btn-primary" @click="store.setTab('merge')">前往合并工作台 →</button>
    </div>
  </section>
</template>
