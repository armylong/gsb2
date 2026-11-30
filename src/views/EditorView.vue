<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { fmt, plannedMsOf } from '../domain/engine'
import { diffScripts } from '../domain/diff'
import { SAMPLE_SCRIPT_REVISED } from '../domain/samples'
import { cloneScript } from '../domain/engine'
import {
  draft,
  draftPending,
  engine,
  markDraftDirty,
  notify,
  persist,
  queueRevision,
  released,
  segments as rehearsalSegments,
  speakers as rehearsalSpeakers,
  status,
  ui,
} from '../domain/store'
import type { AdvanceMode, Segment } from '../domain/types'

const editingId = ref<string | null>(draft.value.segments[0]?.id ?? null)

const draftPlanMs = computed(() => plannedMsOf(draft.value.segments))
const releasedPlanMs = computed(() => plannedMsOf(released.value?.segments ?? []))

const modeCounts = computed(() => {
  const counts = { auto: 0, manual: 0, skip: 0 }
  for (const s of draft.value.segments) counts[s.advance]++
  return counts
})

const startChoices = computed(() =>
  draft.value.segments.map((s, i) => ({ id: s.id, label: `${i + 1}. ${s.title}` })),
)

const pendingDiff = computed(() => {
  const pending = draftPending.value
  const rel = released.value
  if (!pending || !rel) return null
  return diffScripts(rel, pending, engine.value?.currentSegmentId() ?? null)
})

watch(
  () => draft.value.segments.map((s) => s.id).join(','),
  () => {
    if (!draft.value.segments.some((s) => s.id === editingId.value)) {
      editingId.value = draft.value.segments[0]?.id ?? null
    }
  },
)

function touch(): void {
  draft.value.updatedAt = new Date().toISOString()
  markDraftDirty()
  persist()
}

function updateSegment(id: string, patch: Partial<Segment>): void {
  const idx = draft.value.segments.findIndex((s) => s.id === id)
  if (idx === -1) return
  draft.value.segments[idx] = { ...draft.value.segments[idx], ...patch }
  touch()
}

function setAdvance(id: string, advance: AdvanceMode): void {
  updateSegment(id, { advance })
}

function moveSegment(id: string, direction: -1 | 1): void {
  const index = draft.value.segments.findIndex((s) => s.id === id)
  const target = index + direction
  if (index === -1 || target < 0 || target >= draft.value.segments.length) return
  const list = [...draft.value.segments]
  const [item] = list.splice(index, 1)
  list.splice(target, 0, item)
  draft.value.segments = list
  touch()
}

function duplicateSegment(id: string): void {
  const index = draft.value.segments.findIndex((s) => s.id === id)
  if (index === -1) return
  const source = draft.value.segments[index]
  const copy: Segment = {
    ...source,
    id: `seg-${crypto.randomUUID().slice(0, 8)}`,
    title: `${source.title}（副本）`,
  }
  const list = [...draft.value.segments]
  list.splice(index + 1, 0, copy)
  draft.value.segments = list
  editingId.value = copy.id
  touch()
  notify('已复制段落。', 'good')
}

function deleteSegment(id: string): void {
  const index = draft.value.segments.findIndex((s) => s.id === id)
  if (index === -1) return
  draft.value.segments = draft.value.segments.filter((s) => s.id !== id)
  touch()
  notify('段落已删除（改稿保存后才会同步到排练）。', 'info')
}

function addSegment(speakerId?: string): void {
  const sp = speakerId ?? draft.value.speakers[0]?.id ?? ''
  const segment: Segment = {
    id: `seg-${crypto.randomUUID().slice(0, 8)}`,
    speakerId: sp,
    title: '新段落',
    cue: '',
    text: '',
    estimatedSeconds: 90,
    advance: 'manual',
  }
  draft.value.segments = [...draft.value.segments, segment]
  editingId.value = segment.id
  touch()
}

function estimateChanged(id: string, raw: string): void {
  const value = Number.parseInt(raw, 10)
  if (Number.isNaN(value)) return
  updateSegment(id, { estimatedSeconds: Math.max(5, value) })
}

function saveRevision(): void {
  draft.value.revision = Math.max(draft.value.revision, (released.value?.revision ?? 0) + 1)
  queueRevision()
  persist()
  notify(`已保存为待审版本 v${draft.value.revision}。排练仍使用 v${released.value?.revision}，确认接收后才会切换。`, 'good')
}

function loadRevisedSample(): void {
  const next = cloneScript(SAMPLE_SCRIPT_REVISED)
  // Preserve ids/revisions but bump beyond whatever the user is on.
  next.revision = Math.max(draft.value.revision + 1, (released.value?.revision ?? 0) + 1)
  draft.value = next
  markDraftDirty()
  queueRevision()
  persist()
  notify('已载入“临时换稿”样例并保存为待审版本。可切回排练查看差异与是否可接着当前段。', 'good')
  ui.view = 'rehearse'
}

function resetToReleased(): void {
  const rel = released.value
  if (!rel) return
  draft.value = cloneScript(rel)
  markDraftDirty()
  persist()
  notify('已把编辑稿回滚到排练正在使用的版本。', 'info')
}

function speakerName(id: string): string {
  return draft.value.speakers.find((s) => s.id === id)?.name ?? id
}

function speakerColor(id: string): string {
  return draft.value.speakers.find((s) => s.id === id)?.color ?? '#888'
}

function advanceLabel(mode: AdvanceMode): string {
  return mode === 'auto' ? '接着播' : mode === 'skip' ? '计划跳过' : '等确认'
}
</script>

<template>
  <div class="editor">
    <div class="editor-main scroll-thin">
      <div class="editor-head">
        <div style="flex: 1">
          <input
            v-model="draft.title"
            class="title-input"
            @input="touch"
            aria-label="讲座标题"
          />
          <div class="preview-note" style="margin-top: 4px">
            正在编辑 v{{ draft.revision }}（排练使用 v{{ released?.revision ?? '—' }}）·
            草稿 {{ fmt(draftPlanMs) }} / 排练版 {{ fmt(releasedPlanMs) }}
          </div>
        </div>
      </div>

      <div class="speaker-fieldset">
        <div v-for="speaker in draft.speakers" :key="speaker.id" class="speaker-field">
          <span class="swatch" :style="{ background: speaker.color }" />
          <div style="flex: 1; min-width: 0">
            <input v-model="speaker.name" aria-label="讲者姓名" @input="touch" />
            <input
              v-model="speaker.role"
              class="role-input"
              aria-label="讲者角色"
              @input="touch"
            />
          </div>
          <span class="chip">{{ fmt(plannedMsOf(draft.segments.filter((s) => s.speakerId === speaker.id))) }}</span>
        </div>
      </div>

      <div
        v-for="(segment, index) in draft.segments"
        :key="segment.id"
        class="segment-editor"
        :class="{ editing: editingId === segment.id }"
      >
        <div class="segment-editor summary" @click="editingId = editingId === segment.id ? null : segment.id">
          <span class="seg-num">{{ index + 1 }}</span>
          <span class="speaker-dot" :style="{ background: speakerColor(segment.speakerId) }" />
          <span class="seg-title">{{ segment.title || '（未命名段落）' }}</span>
          <span class="chip" :class="segment.advance">{{ advanceLabel(segment.advance) }}</span>
          <span class="seg-est">{{ segment.estimatedSeconds }}s</span>
          <span style="color: var(--text-faint)">{{ editingId === segment.id ? '▴' : '▾' }}</span>
        </div>

        <div v-if="editingId === segment.id" class="seg-form">
          <div class="field-row">
            <label>讲者</label>
            <select
              class="select"
              :value="segment.speakerId"
              @change="updateSegment(segment.id, { speakerId: ($event.target as HTMLSelectElement).value })"
            >
              <option v-for="sp in draft.speakers" :key="sp.id" :value="sp.id">{{ sp.name }}</option>
            </select>
          </div>

          <div class="field-row">
            <label>标题</label>
            <input
              class="input"
              :value="segment.title"
              @input="updateSegment(segment.id, { title: ($event.target as HTMLInputElement).value })"
            />
          </div>

          <div class="field-row">
            <label>提示条</label>
            <input
              class="input"
              :value="segment.cue"
              placeholder="上台动作、灯光、停顿提示…"
              @input="updateSegment(segment.id, { cue: ($event.target as HTMLInputElement).value })"
            />
          </div>

          <div class="field-row">
            <label>正文</label>
            <textarea
              class="textarea"
              :value="segment.text"
              rows="6"
              @input="updateSegment(segment.id, { text: ($event.target as HTMLTextAreaElement).value })"
            />
          </div>

          <div class="field-row">
            <label>预估时长</label>
            <div class="inline-fields">
              <input
                class="input est-input"
                type="number"
                min="5"
                step="5"
                :value="segment.estimatedSeconds"
                @change="estimateChanged(segment.id, ($event.target as HTMLInputElement).value)"
              />
              <span style="color: var(--text-faint); font-size: 12px">秒</span>
              <span style="flex: 1" />
              <div class="advance-toggle">
                <button
                  v-for="m in (['auto', 'manual', 'skip'] as AdvanceMode[])"
                  :key="m"
                  :data-mode="m"
                  :class="{ on: segment.advance === m }"
                  @click="setAdvance(segment.id, m)"
                >
                  {{ advanceLabel(m) }}
                </button>
              </div>
            </div>
          </div>

          <div class="seg-actions">
            <button class="btn small" :disabled="index === 0" @click="moveSegment(segment.id, -1)">↑ 上移</button>
            <button
              class="btn small"
              :disabled="index === draft.segments.length - 1"
              @click="moveSegment(segment.id, 1)"
            >
              ↓ 下移
            </button>
            <button class="btn small" @click="duplicateSegment(segment.id)">复制</button>
            <span style="flex: 1" />
            <button class="btn small danger" @click="deleteSegment(segment.id)">删除</button>
          </div>
        </div>
      </div>

      <button class="btn ghost" style="width: 100%" @click="addSegment()">+ 添加段落</button>
    </div>

    <aside class="editor-side">
      <div class="side-section scroll-thin">
        <h3>稿件概览</h3>
        <div class="stat-grid">
          <div class="stat">
            <div class="k">段落</div>
            <div class="v">{{ draft.segments.length }}</div>
          </div>
          <div class="stat">
            <div class="k">总时长</div>
            <div class="v">{{ fmt(draftPlanMs) }}</div>
          </div>
        </div>
        <div class="advance-mix">
          <div class="mix-row">
            <span style="width: 66px">接着播 {{ modeCounts.auto }}</span>
            <div class="bar"><i :style="{ width: (modeCounts.auto / Math.max(1, draft.segments.length)) * 100 + '%', background: 'var(--green)' }" /></div>
          </div>
          <div class="mix-row">
            <span style="width: 66px">等确认 {{ modeCounts.manual }}</span>
            <div class="bar"><i :style="{ width: (modeCounts.manual / Math.max(1, draft.segments.length)) * 100 + '%', background: 'var(--amber)' }" /></div>
          </div>
          <div class="mix-row">
            <span style="width: 66px">计划跳过 {{ modeCounts.skip }}</span>
            <div class="bar"><i :style="{ width: (modeCounts.skip / Math.max(1, draft.segments.length)) * 100 + '%', background: 'var(--text-faint)' }" /></div>
          </div>
        </div>
      </div>

      <div class="side-section">
        <h3>预览起步段落</h3>
        <div class="start-select">
          <select v-model="ui.startSegmentId" class="select">
            <option :value="null">从头开始</option>
            <option v-for="opt in startChoices" :key="opt.id" :value="opt.id">{{ opt.label }}</option>
          </select>
          <p class="preview-note">
            未开始时，排练页“开始”从这段起步；排练进行中，切换到排练页会直接跳到这段。改稿保存后，只有确认接收才会改变排练所用版本。
          </p>
        </div>
      </div>

      <div class="side-section">
        <h3>临时换稿样例</h3>
        <p class="preview-note" style="margin-bottom: 10px">
          载入一个改过的版本（改写案例段、插入过渡段、拉长问答时长），保存为待审稿。
        </p>
        <button class="btn small" style="width: 100%" @click="loadRevisedSample">
          载入临时换稿样例
        </button>
      </div>

      <div class="side-section" style="border-bottom: none">
        <h3>版本状态</h3>
        <template v-if="draftPending && pendingDiff">
          <p class="preview-note">
            待审 v{{ draftPending.revision }}：{{ pendingDiff.summary }}
          </p>
          <p class="preview-note" style="margin-top: 6px">
            当前段：
            <span :class="pendingDiff.canContinue ? '' : 'diff-badge'">
              {{ pendingDiff.current?.canContinue ? '可接着' : '需重新起步' }}
            </span>
          </p>
        </template>
        <p v-else class="preview-note">暂无待审版本。修改后点“保存为待审版本”。</p>
        <button class="btn small ghost" style="width: 100%; margin-top: 10px" @click="resetToReleased">
          回滚到排练版本
        </button>
      </div>

      <div class="side-actions">
        <button class="btn primary" @click="saveRevision">
          保存为待审版本 <span class="rev-hint">排练不中断</span>
        </button>
        <button
          v-if="draftPending"
          class="btn"
          @click="ui.view = 'rehearse'"
        >
          切换到排练查看差异
        </button>
        <p class="preview-note" style="text-align: center">
          排练状态：{{ status === 'running' ? '进行中' : status === 'paused' ? '已暂停（改稿不计时）' : status === 'ended' ? '已结束' : '未开始' }}
        </p>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.rev-hint {
  font-size: 10.5px;
  opacity: 0.7;
  font-weight: 500;
}
</style>
