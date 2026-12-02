<script setup lang="ts">
import { computed } from 'vue'
import { state, act } from '../store'
import { getSample } from '../samples'
import {
  computeGaps,
  findGap,
  candidatesForGap,
  evaluatePreview,
  gapOverlaps,
  GAP_META,
  effectiveGroups,
  type FixCandidate,
} from '../analysis'
import { fmtMD, fmtFull } from '../date'
import type { GapSegment } from '../types'

const sample = computed(() => getSample(state.sampleId))
const ref = computed(() => state.selectedGap)
const source = computed(() => ref.value?.source ?? 'plan')

const baseEff = computed(() => effectiveGroups(state.draft, source.value))
const baseGaps = computed<GapSegment[]>(() =>
  computeGaps(sample.value.season, sample.value.cellCount, state.draft.reserved, baseEff.value),
)
const target = computed<GapSegment | undefined>(() =>
  ref.value ? findGap(baseGaps.value, ref.value) : undefined,
)

const candidates = computed<FixCandidate[]>(() =>
  target.value ? candidatesForGap(target.value, baseEff.value) : [],
)

const preview = computed(() =>
  state.preview && state.preview.source === source.value ? state.preview : null,
)
const previewEval = computed(() =>
  preview.value
    ? evaluatePreview(state.draft, sample.value.season, sample.value.cellCount, source.value, preview.value)
    : null,
)
const targetClosed = computed(() => {
  if (!target.value || !previewEval.value) return false
  const t = target.value
  return !previewEval.value.next.some((g) => gapOverlaps(t, g))
})

const previewGroup = computed(() =>
  preview.value ? state.draft.groups.find((g) => g.id === preview.value?.groupId) : undefined,
)
const previewNewStart = computed<number | null>(() => {
  if (!preview.value) return null
  const e = baseEff.value.find((x) => x.group.id === preview.value?.groupId)
  return e ? e.startOrd + preview.value.delta : null
})

function colorOf(groupId: string): string {
  return state.draft.groups.find((g) => g.id === groupId)?.color ?? '#888'
}

function candidateEval(c: FixCandidate) {
  return evaluatePreview(state.draft, sample.value.season, sample.value.cellCount, source.value, {
    source: source.value,
    groupId: c.groupId,
    delta: c.delta,
  })
}

function candidateClosed(c: FixCandidate): boolean {
  if (!target.value) return false
  const t = target.value
  return !candidateEval(c).next.some((g) => gapOverlaps(t, g))
}

function chooseCandidate(c: FixCandidate): void {
  act.setPreview({ source: source.value, groupId: c.groupId, delta: c.delta })
}

function onDelta(e: Event): void {
  act.setPreviewDelta(Number((e.target as HTMLInputElement).value))
}

function isActiveCandidate(c: FixCandidate): boolean {
  return preview.value?.groupId === c.groupId && preview.value.delta === c.delta
}
</script>

<template>
  <section id="fix-advisor" class="advisor">
    <template v-if="!ref">
      <h2 class="card-title">④ 调期建议与预览</h2>
      <p class="advisor-empty" style="margin-top: 10px">
        还没有选中空档。<br />
        在 ③ 的空档列表、格子泳道，或点选俯视格子后出现的详情里，点一段空档，<br />
        这里会说明左右哪一组花往前后调可以接上，并预览同时会新露出哪段空白。
      </p>
    </template>

    <template v-else-if="!target">
      <h2 class="card-title">④ 调期建议与预览</h2>
      <p class="advisor-intro" style="margin-top: 10px">
        选中的空档在当前基准方案里已经不存在——可能已经应用了调整，或你刚修改了日期 / 覆盖格数。
      </p>
      <button type="button" class="btn" @click="act.clearGapSelection()">清除选择</button>
    </template>

    <template v-else>
      <div class="card-head" style="margin-bottom: 2px">
        <h2 class="card-title">④ 调期建议 · 第 {{ target.cell + 1 }} 格</h2>
        <span class="badge" :class="`badge-${target.kind}`">{{ GAP_META[target.kind].label }}</span>
        <span class="gap-card-dates">
          {{ fmtMD(target.startOrd) }} – {{ fmtMD(target.endOrd) }} · 共 {{ target.days }} 天
        </span>
        <span style="flex: 1"></span>
        <button type="button" class="btn btn-sm" @click="act.clearGapSelection()">关闭</button>
      </div>

      <p class="advisor-intro">{{ GAP_META[target.kind].hint }}</p>

      <div v-if="candidates.length" class="cand-grid">
        <button
          v-for="c in candidates"
          :key="c.key"
          type="button"
          class="cand-card"
          :class="{ active: isActiveCandidate(c) }"
          @click="chooseCandidate(c)"
        >
          <h4>
            <span class="dot" :style="{ background: colorOf(c.groupId) }"></span>
            {{ c.side === 'left' ? '← 空档左侧组' : '空档右侧组 →' }}「{{ c.groupName }}」
            <span v-if="c.fixed" class="lock-tag">🔒 固定组</span>
          </h4>
          <div class="cand-move">{{ c.moveLabel }}，恰好补齐这 {{ target.days }} 天空档</div>
          <div class="cand-rationale">{{ c.rationale }}</div>
          <div class="cand-effect">
            <span class="badge" :class="candidateClosed(c) ? 'badge-good' : 'badge-bridge'">
              {{ candidateClosed(c) ? '✓ 可接上所选空档' : '仍有残余断档' }}
            </span>
            <span>消失 {{ candidateEval(c).diff.closed.length }} 段</span>
            <span>新露出 {{ candidateEval(c).diff.openedRuns.length }} 段</span>
          </div>
        </button>
      </div>

      <div v-else class="empty-hint">
        这段空档两侧没有可平移的相邻花组（该格整季未安排花）。请在右侧「花组编辑」里把相邻花组的覆盖格数扩大到这一格，或新增一组花。
      </div>

      <div
        v-if="preview && previewGroup && previewNewStart !== null && previewEval"
        class="preview-result"
      >
        <div class="slider-row">
          <span style="font-size: 12.5px; font-weight: 800; white-space: nowrap">
            微调「{{ previewGroup.name }}」
          </span>
          <input
            type="range"
            min="-30"
            max="30"
            step="1"
            :value="preview.delta"
            aria-label="平移天数"
            @input="onDelta"
          />
          <span class="delta-value">{{ preview.delta > 0 ? `+${preview.delta}` : preview.delta }} 天</span>
        </div>
        <p class="help-text">
          预览后该组初花日变为 <b style="color: var(--ink)">{{ fmtFull(previewNewStart) }}</b>
          （整组花期同步平移，且作用于它覆盖的全部相邻格）。
          <span v-if="targetClosed" class="badge badge-good" style="margin-left: 6px">✓ 所选空档已接上</span>
          <span v-else class="badge badge-bridge" style="margin-left: 6px">所选空档仍未完全接上，可继续拖滑块</span>
        </p>

        <div class="preview-diff">
          <div class="diff-col closed">
            <h5>✅ 调整后消失 / 接上的空档（{{ previewEval.diff.closed.length }}）</h5>
            <div v-for="g in previewEval.diff.closed" :key="`closed-${g.id}`" class="diff-item">
              <span class="badge" :class="`badge-${g.kind}`">{{ GAP_META[g.kind].short }}</span>
              第 {{ g.cell + 1 }} 格 · {{ fmtMD(g.startOrd) }}–{{ fmtMD(g.endOrd) }} · {{ g.days }} 天
            </div>
            <div v-if="previewEval.diff.closed.length === 0" class="diff-empty">没有空档因此消失</div>
          </div>

          <div class="diff-col opened">
            <h5>⚠️ 同时新露出的空白（{{ previewEval.diff.openedRuns.length }}）</h5>
            <div v-for="g in previewEval.diff.openedRuns" :key="`opened-${g.id}`" class="diff-item">
              <span class="badge" :class="`badge-${g.kind}`">{{ GAP_META[g.kind].short }}</span>
              第 {{ g.cell + 1 }} 格 · {{ fmtMD(g.startOrd) }}–{{ fmtMD(g.endOrd) }} · {{ g.days }} 天
            </div>
            <div v-if="previewEval.diff.openedRuns.length === 0" class="diff-empty">
              没有新露出空白——这是干净的接上方案
            </div>
          </div>
        </div>

        <div class="preview-actions">
          <button type="button" class="btn btn-primary" @click="act.applyPreview()">
            ✓ 应用此调整到当前试法
          </button>
          <button type="button" class="btn" @click="act.cancelPreview()">取消预览</button>
          <span class="help-text" style="align-self: center">
            应用后写入右侧开始日；若不满意，可用页头「回到原计划」整体撤销
          </span>
        </div>
      </div>
    </template>
  </section>
</template>
