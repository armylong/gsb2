<script setup lang="ts">
import { computed } from 'vue'
import {
  locateProblem,
  remarkFromProblem,
  resolveProblem,
  setProblemDrawerOpen,
  state,
} from '../store'

const open = computed(() => state.problems.filter((p) => p.status === 'open'))
const resolvedCount = computed(() => state.problems.filter((p) => p.status === 'resolved').length)

function docTitle(docId: string) {
  return state.docs.find((d) => d.id === docId)?.title ?? '未知稿件'
}
function paraLabel(paragraphId: string) {
  for (const d of state.docs) {
    const p = d.paragraphs.find((x) => x.id === paragraphId)
    if (p) return p.label
  }
  return paragraphId
}

/** 把旧文上下文里的【丢失字】渲染成高亮（数据里 context 用 【…】 包裹） */
function contextParts(ctx: string): { text: string; lost: boolean }[] {
  const parts: { text: string; lost: boolean }[] = []
  const re = /【([^】]*)】/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(ctx)) !== null) {
    if (m.index > last) parts.push({ text: ctx.slice(last, m.index), lost: false })
    parts.push({ text: m[1], lost: true })
    last = m.index + m[0].length
  }
  if (last < ctx.length) parts.push({ text: ctx.slice(last), lost: false })
  return parts
}
</script>

<template>
  <template v-if="state.ui.problemDrawerOpen">
    <div class="drawer-overlay" @click="setProblemDrawerOpen(false)" />
    <aside class="drawer" role="dialog" aria-label="待确认位置列表">
      <div class="drawer-head">
        <h2>⚠ 待确认位置（{{ open.length }}）</h2>
        <span v-if="resolvedCount" class="diff-pill added">已处理 {{ resolvedCount }}</span>
        <button class="icon-btn" title="关闭（Esc）" @click="setProblemDrawerOpen(false)">✕</button>
      </div>

      <div class="drawer-body">
        <div v-if="open.length === 0" class="drawer-empty">
          🎉 没有待确认的位置。<br />
          在左侧改原文时，被删掉或替换的标注字会自动出现在这里，<br />
          可以定位到附近文字重新选标。
        </div>

        <article v-for="p in open" :key="p.id" class="drawer-problem">
          <div class="drawer-problem-head">
            <span class="reason-tag" :class="p.reason">{{ p.reason === 'replaced' ? '被替换' : '被删除' }}</span>
            <span class="drawer-problem-loc">{{ docTitle(p.docId) }} · {{ paraLabel(p.paragraphId) }}</span>
          </div>
          <p>
            原读音 <span class="problem-reading">{{ p.reading }}</span>
            对应的字「<b style="color:var(--danger)">{{ p.lostText }}</b>」未能跟着原文走。
          </p>
          <div class="ctx">
            <template v-for="(part, i) in contextParts(p.context)" :key="i">
              <span v-if="part.lost" class="lost-mark">{{ part.text }}</span>
              <span v-else>{{ part.text }}</span>
            </template>
          </div>
          <p style="color:var(--muted)">附近幸存文字：<b style="color:var(--ink-soft)">「{{ p.hint }}」</b></p>
          <div class="drawer-problem-actions">
            <button class="btn btn-sm btn-primary" @click="locateProblem(p)">📍 定位到附近文字</button>
            <button class="btn btn-sm btn-gold" @click="remarkFromProblem(p)">✎ 用原读音重标</button>
            <button class="btn btn-sm" @click="resolveProblem(p.id)">忽略</button>
          </div>
        </article>
      </div>
    </aside>
  </template>
</template>
