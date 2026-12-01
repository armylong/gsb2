<template>
  <div class="panel apply-panel">
    <header class="panel-head">
      <div>
        <h3>批量应用</h3>
        <p class="muted small">
          {{ plan.edits.length }} 处替换 · {{ plan.pendingKeepCount }} 处保留 · 冲突
          {{ plan.conflicts.length }} 处 · 影响 {{ plan.paragraphCount }} 段
        </p>
      </div>
      <div class="panel-actions">
        <button class="ghost" :disabled="undoCount === 0" @click="$emit('undo')">
          撤回上一批 ({{ undoCount }})
        </button>
        <button class="primary" :disabled="plan.edits.length === 0" @click="$emit('apply')">
          应用 {{ plan.edits.length }} 处替换
        </button>
        <button class="ghost" @click="$emit('export-json')">导出 JSON</button>
        <button class="ghost" @click="$emit('export-csv')">导出 CSV</button>
      </div>
    </header>

    <div class="panel-body">
      <div v-if="plan.conflicts.length" class="conflicts">
        <h4>冲突：附近文字已被编辑（{{ plan.conflicts.length }}）</h4>
        <article v-for="conflict in plan.conflicts" :key="conflict.decisionId" class="conflict-card">
          <header>
            <span class="pill conflict">冲突</span>
            <strong>“{{ conflict.matchedText }}”</strong>
            <span class="muted small">{{ conflict.sectionTitle }} · {{ conflict.paragraphTitle }}</span>
            <button class="link" @click="$emit('remove-decision', conflict.decisionId)">放弃这条决定</button>
          </header>
          <p class="muted small">{{ conflict.message }}</p>
          <dl class="kv compact">
            <dt>原锚点</dt>
            <dd>{{ conflict.expectedContext }}</dd>
            <dt>当前附近</dt>
            <dd>{{ conflict.currentContext }}</dd>
          </dl>
          <div v-if="conflict.candidates.length" class="candidates">
            <span class="muted small">重新定位到：</span>
            <button
              v-for="candidate in conflict.candidates"
              :key="`${candidate.start}-${candidate.end}`"
              class="candidate"
              @click="$emit('relocate', conflict.decisionId, candidate.start, candidate.end)"
            >
              <span class="candidate-text">“{{ candidate.text }}”</span>
              <span class="muted small">{{ candidate.contextBefore }}<mark>{{ candidate.text }}</mark>{{ candidate.contextAfter }}</span>
              <span class="candidate-note">{{ candidate.note }}</span>
            </button>
          </div>
          <p v-else class="muted small">没有可用的定位候选；可放弃该决定，或到段落里手动修改。</p>
        </article>
      </div>

      <div v-if="plan.previews.length" class="previews">
        <h4>应用前后对比（{{ plan.previews.length }} 段）</h4>
        <article v-for="preview in plan.previews" :key="preview.paragraphId" class="preview-card">
          <header class="preview-head">
            <span class="tag" :class="preview.sectionType">{{ sectionLabel(preview.sectionType) }}</span>
            <strong>{{ preview.paragraphTitle }}</strong>
            <span class="muted small">{{ preview.editCount }} 处替换</span>
          </header>
          <div class="diff-columns">
            <div class="diff-col">
              <span class="diff-label">应用前</span>
              <p>{{ preview.before }}</p>
            </div>
            <div class="diff-col">
              <span class="diff-label">应用后</span>
              <p>
                <span
                  v-for="(segment, index) in preview.segments"
                  :key="index"
                  :class="['diff-segment', segment.type]"
                  >{{ segment.text }}</span
                >
              </p>
            </div>
          </div>
        </article>
      </div>

      <div v-if="lastDiffs.length" class="last-batch">
        <h4>上一批已完成 · 应用前后对比（可一键撤回）</h4>
        <article v-for="entry in lastDiffs" :key="entry.paragraphId" class="preview-card compact">
          <header class="preview-head">
            <strong>{{ entry.sectionTitle }} · {{ entry.paragraphTitle }}</strong>
          </header>
          <div class="diff-columns">
            <div class="diff-col">
              <span class="diff-label">批改前</span>
              <p>{{ entry.before }}</p>
            </div>
            <div class="diff-col">
              <span class="diff-label">批改后</span>
              <p>
                <span
                  v-for="(segment, index) in entry.segments"
                  :key="index"
                  :class="['diff-segment', segment.type]"
                  >{{ segment.text }}</span
                >
              </p>
            </div>
          </div>
        </article>
      </div>

      <div
        v-if="!plan.previews.length && !plan.conflicts.length && !lastDiffs.length"
        class="empty-panel muted"
      >
        还没有待应用的决定。在左侧选中命中并“确认保留”或选择替代写法后，这里会显示前后差异与冲突。
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { ApplyPlan, ParagraphDiffPreview, SectionType, DiffSegment } from '../core/types'
import { SECTION_LABELS } from '../labels'

interface LastDiff {
  paragraphId: string
  paragraphTitle: string
  sectionTitle: string
  before: string
  after: string
  segments: DiffSegment[]
}

const props = defineProps<{
  plan: ApplyPlan
  paragraphTitle: (paragraphId: string) => string
  undoCount: number
  lastDiffs?: LastDiff[]
}>()

defineEmits<{
  apply: []
  undo: []
  relocate: [decisionId: string, start: number, end: number]
  'remove-decision': [decisionId: string]
  'export-json': []
  'export-csv': []
}>()

function sectionLabel(type: SectionType): string {
  return SECTION_LABELS[type]
}

const lastDiffs = computed(() => props.lastDiffs ?? [])
void (null as unknown as ParagraphDiffPreview)
</script>
