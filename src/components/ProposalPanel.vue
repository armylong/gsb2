<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { adoptProposal, activeParagraph, setPreviewSource, state } from '../store'
import ProposalDiff from './ProposalDiff.vue'

const current = computed(() => activeParagraph())
const paragraphId = computed(() => current.value?.para.id ?? '')
const proposals = computed(() => current.value?.para.proposals ?? [])
const adoptedId = computed(() => current.value?.para.adoptedProposalId ?? null)
const expandedId = ref<string | null>(proposals.value[0]?.id ?? null)

// 切换段落时，默认展开新段落的第一份建议差异，方便直接对比
watch(paragraphId, () => {
  expandedId.value = proposals.value[0]?.id ?? null
})

function formatTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function toggle(id: string) {
  expandedId.value = expandedId.value === id ? null : id
}

function preview(id: string) {
  setPreviewSource(`proposal:${id}`)
}

function adopt(id: string) {
  if (!paragraphId.value) return
  adoptProposal(paragraphId.value, id)
  expandedId.value = null
}
</script>

<template>
  <section class="rail-card">
    <div class="rail-card-head">
      <h2 class="rail-card-title"><span class="dot" style="background:var(--gold)" />同事建议标法</h2>
      <div class="rail-spacer" />
    </div>

    <div v-if="!current" class="preview-empty">选择段落之后，可在这里听取同事的另一份标法。</div>

    <template v-else>
      <p v-if="proposals.length === 0" class="preview-meta" style="margin:0">
        这段还没有同事建议。示例稿件里的「乐乐」「林黛玉」「Alice」等段落预置了同事小周 / 导演阿May / Leo 的备选标法，
        可以先预览、对比差异，再决定是否采用。
      </p>

      <div
        v-for="p in proposals"
        :key="p.id"
        class="proposal-card"
        :class="{ 'active-source': state.ui.previewSource === `proposal:${p.id}` }"
      >
        <div class="proposal-head">
          <span class="proposal-author">{{ p.author }}</span>
          <span class="proposal-title">{{ p.title }}</span>
          <span class="proposal-time">{{ formatTime(p.createdAt) }}</span>
        </div>
        <p class="proposal-note">💬 {{ p.note }}</p>
        <div class="proposal-actions">
          <button class="btn btn-sm" @click="preview(p.id)">👀 在预览中查看</button>
          <button class="btn btn-sm" @click="toggle(p.id)">
            {{ expandedId === p.id ? '收起差异' : `对比差异（${p.items.length} 条）` }}
          </button>
          <button
            class="btn btn-sm btn-gold"
            :disabled="adoptedId === p.id"
            @click="adopt(p.id)"
          >
            {{ adoptedId === p.id ? '✓ 已采用此版' : '采用这版标法' }}
          </button>
        </div>
        <ProposalDiff v-if="expandedId === p.id" :paragraph-id="paragraphId" :proposal-id="p.id" />
      </div>
    </template>
  </section>
</template>
