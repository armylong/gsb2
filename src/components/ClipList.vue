<script setup lang="ts">
import { computed, ref } from 'vue'
import ClipReview from './ClipReview.vue'
import FrameListDialog from './FrameListDialog.vue'
import { state, clips, removeClip, stopClipCollection, exportClipText, exportFrameListText, trackFor, downloadText } from '../core/state'
import { coverageOfClip, CLIP_COLORS } from '../core/clipStore'
import { fmt3, fmtMs, fmtPct } from '../core/format'
import type { Clip } from '../core/types'

const activeId = ref<string | null>(null)
const copiedId = ref<string | null>(null)
const exportingId = ref<string | null>(null)
const listClipId = ref<string | null>(null)

const rows = computed(() => {
  state.tick
  state.newestFrameNo
  return clips.list().map((clip) => {
    const cov = coverageOfClip(clip)
    return {
      clip,
      cov,
      progress: clips.progress(clip),
      internalGaps: cov.gaps.filter((g) => g.prevFrameNo !== null && g.nextFrameNo !== null).length,
      color: CLIP_COLORS[clip.colorIndex % CLIP_COLORS.length]!,
      track: trackFor(clip),
    }
  })
})

function statusText(clip: Clip): string {
  if (clip.status === 'collecting') return '收集中'
  if (clip.status === 'complete') return '已完成'
  return clip.endReason === 'source-stopped' ? '源停止' : clip.endReason === 'ended-by-user' ? '手动结束' : '未收满'
}

function statusClass(clip: Clip): string {
  return clip.status === 'complete' ? 'complete' : clip.status === 'collecting' ? 'collecting' : 'truncated'
}

function endReasonText(clip: Clip): string {
  switch (clip.endReason) {
    case 'reached-mark-end': return '已收满标记后时长'
    case 'source-stopped': return '源在收集时停止'
    case 'ended-by-user': return '手动结束收集'
    default: return ''
  }
}

function toggle(id: string): void {
  activeId.value = activeId.value === id ? null : id
}

function exportOne(clip: Clip): void {
  downloadText(`${clip.id}.framewatch.txt`, exportFrameListText(clip), 'text/plain')
  exportingId.value = clip.id
  setTimeout(() => {
    if (exportingId.value === clip.id) exportingId.value = null
  }, 1200)
}

function exportJson(clip: Clip): void {
  downloadText(`${clip.id}.framewatch.json`, exportClipText(clip), 'application/json')
}

async function copyOne(clip: Clip): Promise<void> {
  const text = exportFrameListText(clip)
  try {
    await navigator.clipboard.writeText(text)
    copiedId.value = clip.id
    setTimeout(() => {
      if (copiedId.value === clip.id) copiedId.value = null
    }, 1600)
  } catch {
    copiedId.value = null
  }
}

function viewReadable(clip: Clip): void {
  listClipId.value = clip.id
}

const listClip = computed(() => {
  const id = listClipId.value
  if (!id) return null
  return clips.list().find((c) => c.id === id) ?? null
})
</script>

<template>
  <section class="card">
    <div class="card-title">
      <h2>标记片段</h2>
      <span class="hint">可重叠 · 各自独立跟踪</span>
    </div>

    <div v-if="!rows.length" class="empty">还没有标记。按 M 或点「打标记」；连续按两次会得到两份重叠片段。</div>

    <div v-else class="rows">
      <span class="tiny muted export-hint">帧清单与导出在收集完成后可用。</span>
      <div v-for="r in rows" :key="r.clip.id" class="clip-row" :class="{ active: activeId === r.clip.id, collecting: r.clip.status === 'collecting' }">
        <div class="row-head">
          <span class="dot" :style="{ background: r.color }" />
          <strong class="num">{{ 'C' + (r.clip.colorIndex + 1) }}</strong>
          <span class="chip" :class="statusClass(r.clip)">
            <span v-if="r.clip.status === 'collecting'" class="spin" />
            {{ statusText(r.clip) }}
          </span>
          <span class="tiny muted">标记 {{ fmt3(r.clip.markAt) }}s · 请求 {{ fmt3(r.clip.before) }}+{{ fmt3(r.clip.after) }}s</span>
          <span class="spacer" />
          <span v-if="r.clip.status === 'collecting'" class="tiny num muted">
            收集中 {{ (r.progress * 100).toFixed(0) }}%（目标 {{ fmt3(r.clip.after) }}s）
          </span>
          <span v-else class="tiny num" :class="{ warn: r.cov.covered / Math.max(1e-6, r.cov.requestedSpan) < 0.995 }">
            实际覆盖 {{ fmt3(r.cov.covered) }}s / {{ fmt3(r.cov.requestedSpan) }}s
            <span class="muted">({{ fmtPct(r.cov.covered, r.cov.requestedSpan) }})</span>
          </span>
        </div>

        <div v-if="r.clip.status === 'collecting'" class="progress">
          <div class="bar"><div class="fill" :style="{ width: (r.progress * 100) + '%' }" /></div>
          <span class="tiny muted">已收到标记后 {{ fmt3(r.progress * r.clip.after) }} / {{ fmt3(r.clip.after) }}s</span>
          <button class="sm ghost" @click="stopClipCollection(r.clip.id)">提前结束</button>
        </div>

        <div class="row-actions">
          <button class="sm" @click="toggle(r.clip.id)">{{ activeId === r.clip.id ? '收起回看' : '独立回看' }}</button>
          <button class="sm" :disabled="r.clip.status === 'collecting'" @click="viewReadable(r.clip)">帧清单</button>
          <button class="sm" :disabled="r.clip.status === 'collecting'" @click="copyOne(r.clip)">{{ copiedId === r.clip.id ? '已复制' : '复制清单' }}</button>
          <button class="sm" :disabled="r.clip.status === 'collecting'" @click="exportOne(r.clip)">{{ exportingId === r.clip.id ? '已导出' : '导出清单' }}</button>
          <button class="sm ghost" :disabled="r.clip.status === 'collecting'" @click="exportJson(r.clip)" title="JSON 备选格式">JSON</button>
          <span class="spacer" />
          <button class="sm danger" @click="removeClip(r.clip.id)">删除</button>
        </div>

        <div v-if="r.clip.status !== 'collecting'" class="tiny muted detail">
          <span v-if="endReasonText(r.clip)">{{ endReasonText(r.clip) }} · </span>
          <span>实际帧数 {{ r.cov.frameCount }} · 首帧 {{ r.cov.firstFrameNo ?? '—' }} → 末帧 {{ r.cov.lastFrameNo ?? '—' }}</span>
          <span v-if="r.cov.headMissing > 0.0005"> · 开头不足 {{ fmtMs(r.cov.headMissing) }}</span>
          <span v-if="r.cov.tailMissing > 0.0005"> · 结尾不足 {{ fmtMs(r.cov.tailMissing) }}</span>
          <span v-if="r.cov.internalGapTotal > 0.0005"> · 窗内间隔 {{ fmtMs(r.cov.internalGapTotal) }}（{{ r.internalGaps }} 处）</span>
        </div>

        <div v-if="activeId === r.clip.id" class="review-wrap">
          <ClipReview :clip="r.clip" />
        </div>
      </div>
    </div>

    <FrameListDialog v-if="listClip" :clip="listClip" @close="listClipId = null" />
  </section>
</template>

<style scoped>
.rows { display: flex; flex-direction: column; gap: 10px; }
.clip-row { border: 1px solid var(--hair); border-radius: 9px; padding: 10px 12px; background: rgba(255,255,255,0.015); }
.clip-row.collecting { border-color: rgba(240,196,106,0.35); background: rgba(240,196,106,0.04); }
.clip-row.active { border-color: rgba(57,135,229,0.45); background: rgba(57,135,229,0.05); }
.row-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dot { width: 9px; height: 9px; border-radius: 50%; flex: none; }
.spacer { flex: 1; }
.chip.complete { border-color: rgba(12,163,12,0.4); color: #b8e5b8; }
.chip.collecting { border-color: rgba(250,178,25,0.45); color: #f0d49a; }
.chip.truncated { border-color: rgba(236,131,90,0.45); color: #f3bfa5; }
.spin { width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid currentColor; border-top-color: transparent; animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.progress { display: flex; align-items: center; gap: 10px; margin-top: 8px; }
.progress .bar { flex: 1; height: 5px; border-radius: 3px; background: rgba(255,255,255,0.08); overflow: hidden; }
.progress .fill { height: 100%; background: #f0c46a; border-radius: 3px; transition: width 120ms linear; }
.export-hint { display: block; margin-bottom: 6px; }
.row-actions { display: flex; align-items: center; gap: 6px; margin-top: 9px; flex-wrap: wrap; }
.detail { margin-top: 7px; line-height: 1.5; }
.warn { color: #f0c46a; }
.review-wrap { margin-top: 12px; border-top: 1px solid var(--hair); padding-top: 12px; }
.empty { color: var(--muted); font-size: 12px; padding: 16px; text-align: center; border: 1px dashed var(--hair-strong); border-radius: 8px; }
</style>
