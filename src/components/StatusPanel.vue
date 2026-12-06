<script setup lang="ts">
import { computed } from 'vue'
import type { ReaderMetrics } from '../lib/types'

const props = defineProps<{
  metrics: ReaderMetrics | null
  selectedId: string | null
  label: string
}>()

const phaseText = {
  natural: '在原位置',
  pinned: '已吸住',
  exiting: '正在退出',
} as const

const selected = computed(() =>
  props.metrics ? props.metrics.heads.find(h => h.id === props.selectedId) ?? null : null,
)

function num(value: number | null | undefined, unit = 'px') {
  if (value === null || value === undefined) return '—'
  return `${value}${unit}`
}
</script>

<template>
  <section class="panel panel-status" aria-labelledby="status-title">
    <header class="panel-head">
      <h2 id="status-title">{{ label }}</h2>
      <span class="status-count mono">{{ metrics?.heads.length ?? 0 }} 个标题</span>
    </header>

    <p v-if="!metrics" class="empty">尚未测量</p>

    <template v-else>
      <div class="stat-grid mono">
        <span class="stat-key">scrollTop</span>
        <span class="stat-val">{{ metrics.scrollTop }}</span>
        <span class="stat-key">视口高度</span>
        <span class="stat-val">{{ metrics.viewportHeight }}</span>
        <span class="stat-key">可滚动上限</span>
        <span class="stat-val">{{ metrics.maxScroll }}</span>
      </div>

      <div class="stack-line">
        <span>叠层：一级 {{ metrics.stack.h1 }} + 二级 {{ metrics.stack.h2 }} =</span>
        <strong class="mono">{{ metrics.stack.stacked }}px</strong>
        <span class="mono muted">（占视口 {{ metrics.stack.ratio }}%）</span>
      </div>
      <p v-if="metrics.stack.demotedH1" class="notice">
        一级标题实测 {{ metrics.stack.h1 }}px 已超过视口 {{ metrics.stack.ratio }}%，一级标题临时回落到普通流。
      </p>
      <p v-else-if="metrics.stack.demotedH2" class="notice">
        两级标题合计 {{ metrics.stack.h1 + metrics.stack.h2 }}px 超过阈值 {{ metrics.stack.threshold }}px，
        二级标题临时回落到普通流，避免挡住正文。
      </p>
      <p v-else-if="!metrics.stack.guardEnabled" class="notice notice-soft">
        防遮挡阈值已关闭：叠层可能盖住正文。
      </p>

      <div v-if="selected" class="selected-card">
        <div class="selected-head">
          <span class="level-tag" :class="`level-tag--${selected!.level}`">H{{ selected!.level }}</span>
          <span class="selected-title">{{ selected!.title }}</span>
        </div>
        <ul class="facts">
          <li>
            <span class="fact-key">滚动区域</span>
            <span class="fact-val">
              {{ selected!.docId === 'preview' ? '预览滚动区' : '正文滚动区' }}
              <span class="mono muted">scrollTop {{ metrics.scrollTop }}</span>
            </span>
          </li>
          <li>
            <span class="fact-key">受约束于</span>
            <span class="fact-val">
              {{ selected!.ownerKind === 'chapter' ? '章节' : '小节' }}
              <code>{{ selected!.ownerLabel }}</code>
            </span>
          </li>
          <li>
            <span class="fact-key">当前状态</span>
            <span class="fact-val">
              <span class="phase-chip" :class="`phase-chip--${selected!.phase}`">
                {{ phaseText[selected!.phase] }}
              </span>
              <span v-if="selected!.phase === 'exiting'" class="mono muted phase-extra">
                已让出 {{ num(selected!.exitedPx) }}
              </span>
            </span>
          </li>
          <li>
            <span class="fact-key">实际高度</span>
            <span class="fact-val mono">{{ num(selected!.height) }}</span>
          </li>
          <li>
            <span class="fact-key">吸顶线</span>
            <span class="fact-val mono">top {{ num(selected!.stickyTop) }}</span>
          </li>
          <li>
            <span class="fact-key">吸住区间</span>
            <span class="fact-val mono">{{ num(selected!.stickStart) }} → {{ num(selected!.stickEnd) }}</span>
          </li>
          <li v-if="selected!.level === 2 && selected!.phase === 'pinned'">
            <span class="fact-key">叠层让位</span>
            <span class="fact-val mono">向下让 {{ num(selected!.stickyTop) }}（本章一级标题实测高度）</span>
          </li>
          <li v-if="selected!.phase === 'natural'">
            <span class="fact-key">距吸住</span>
            <span class="fact-val mono">还剩 {{ num(Math.round(selected!.stickStart - metrics.scrollTop)) }}</span>
          </li>
          <li v-if="selected!.phase === 'exiting'">
            <span class="fact-key">让出起点</span>
            <span class="fact-val mono">scrollTop {{ num(Math.round(selected!.stickEnd)) }}</span>
          </li>
        </ul>
        <p class="selected-note">
          {{
            selected!.ownerKind === 'part'
              ? '约束盒是本小节：正文走完，小节下沿把标题推走。右侧轨道上的灰块是约束盒，绿块是可吸顶区间。'
              : '约束盒是整章：下一章到来时，本章标题被章节下沿推走。右侧轨道上的灰块是约束盒，绿块是可吸顶区间。'
          }}
        </p>
      </div>
      <p v-else class="empty">点选任一标题，查看它受哪个滚动区约束、当前状态与可用范围。</p>
    </template>
  </section>
</template>
