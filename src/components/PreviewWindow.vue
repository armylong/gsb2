<script setup lang="ts">
import { computed } from 'vue'
import type { Finding } from '@/engine/types'
import type { WindowConfig } from '@/state/workspace'
import { ruleSummary } from '@/engine/labels'
import { FONT_PRESETS, THEME_LIST, WIDTH_PRESETS, widthPresetLabel } from '@/engine/themes'
import type { ReadingEnv } from '@/engine/types'

const props = defineProps<{
  id: 'A' | 'B'
  config: WindowConfig
  env: ReadingEnv
  planSignature: string
  measurementSource: 'dom' | 'estimate' | null
  findings: Finding[]
  hiddenCount: number
  visibleCount: number
  columnOverflowPx: number
  /** 本窗口用到后备内容的版块摘要。 */
  fallbackSummary: Array<{ blockId: string; label: string; kinds: string[] }>
}>()

const emit = defineEmits<{
  'update:width': [value: number]
  'update:font': [value: number]
  'update:source': [value: 'original' | 'draft']
  'select-block': [blockId: string]
}>()

const title = computed(() => (props.id === 'A' ? '窗口 A' : '窗口 B'))
const sourceTag = computed(() => (props.config.source === 'original' ? '原稿' : '修改稿'))
const themeLabel = computed(
  () => THEME_LIST.find((theme) => theme.key === props.env.theme)?.label ?? props.env.theme,
)
const issues = computed(() => props.findings.filter((item) => item.severity === 'issue'))
const notes = computed(() => props.findings.filter((item) => item.severity === 'note'))
// 列表同时展示问题与说明: 自然折行这类"可接受"的结论也要看得见。
const listed = computed(() => [...issues.value, ...notes.value])

function findingLabel(blockId: string | null): string {
  return blockId ?? 'window'
}
</script>

<template>
  <section class="window-card" :data-window="id">
    <header class="window-head">
      <div class="window-title">
        <span class="window-dot" aria-hidden="true"></span>
        <h2>{{ title }}</h2>
        <span class="tag" :class="config.source === 'original' ? 'tag-original' : 'tag-draft'">
          {{ sourceTag }}
        </span>
        <span class="tag tag-muted">{{ themeLabel }}</span>
      </div>
      <div class="window-metrics">
        <span>{{ widthPresetLabel(env.bodyWidthPx) }}</span>
        <span>{{ env.baseFontSizePx }}px 字号</span>
        <span class="metric-source">
          {{
            measurementSource === 'dom'
              ? '浏览器实测'
              : measurementSource === 'estimate'
                ? '版式估算'
                : '等待测量'
          }}
        </span>
      </div>
    </header>

    <div class="window-controls">
      <div class="control-group">
        <span class="control-label">正文宽度</span>
        <input
          :value="env.bodyWidthPx"
          type="range"
          min="240"
          max="900"
          step="1"
          :aria-label="`${title}正文宽度`"
          :data-control="`width-${id}`"
          @input="emit('update:width', Number(($event.target as HTMLInputElement).value))"
        />
        <output class="control-value">{{ env.bodyWidthPx }}px</output>
      </div>
      <div class="control-group control-group-presets">
        <span class="control-label">宽度预设</span>
        <div class="chip-row" role="group" :aria-label="`${title}宽度预设`">
          <button
            v-for="preset in WIDTH_PRESETS"
            :key="preset.key"
            type="button"
            class="chip"
            :class="{ active: env.bodyWidthPx === preset.widthPx }"
            :title="`${preset.hint} (${preset.widthPx}px)`"
            :aria-pressed="env.bodyWidthPx === preset.widthPx"
            :data-width-preset="preset.key"
            @click="emit('update:width', preset.widthPx)"
          >{{ preset.label }}</button>
        </div>
      </div>
      <div class="control-group">
        <span class="control-label">阅读字号</span>
        <input
          :value="env.baseFontSizePx"
          type="range"
          min="11"
          max="26"
          step="1"
          :aria-label="`${title}阅读字号`"
          :data-control="`font-${id}`"
          @input="emit('update:font', Number(($event.target as HTMLInputElement).value))"
        />
        <output class="control-value">{{ env.baseFontSizePx }}px</output>
        <div class="chip-row" role="group" :aria-label="`${title}字号预设`">
          <button
            v-for="font in FONT_PRESETS"
            :key="font"
            type="button"
            class="chip"
            :class="{ active: env.baseFontSizePx === font }"
            :aria-pressed="env.baseFontSizePx === font"
            :data-font-preset="font"
            @click="emit('update:font', font)"
          >{{ font }}</button>
        </div>
      </div>
      <div class="control-group control-group-compact">
        <span class="control-label">左侧内容</span>
        <div class="segmented" role="group" :aria-label="`${title}内容来源`">
          <button
            type="button"
            :class="{ active: config.source === 'original' }"
            :aria-pressed="config.source === 'original'"
            :data-control="`source-original-${id}`"
            @click="emit('update:source', 'original')"
          >原稿</button>
          <button
            type="button"
            :class="{ active: config.source === 'draft' }"
            :aria-pressed="config.source === 'draft'"
            :data-control="`source-draft-${id}`"
            @click="emit('update:source', 'draft')"
          >修改稿</button>
        </div>
      </div>
    </div>

    <div class="window-status">
      <span class="status-chip" :class="measurementSource === 'dom' ? 'chip-ok' : 'chip-idle'">
        <span class="status-key">条件</span>{{ widthPresetLabel(env.bodyWidthPx) }} · {{ env.baseFontSizePx }}px
      </span>
      <span class="status-chip" :class="issues.length > 0 ? 'chip-issue' : 'chip-ok'">
        <span class="status-key">问题</span>{{ issues.length }}
      </span>
      <span class="status-chip" :class="notes.length > 0 ? 'chip-note' : 'chip-idle'">
        <span class="status-key">说明</span>{{ notes.length }}
      </span>
      <span class="status-chip chip-idle">
        <span class="status-key">展示</span>{{ visibleCount }} 块
      </span>
      <span v-if="hiddenCount > 0" class="status-chip chip-issue">
        <span class="status-key">未展示</span>{{ hiddenCount }} 块
      </span>
      <span v-if="columnOverflowPx > 0" class="status-chip chip-issue">
        <span class="status-key">横向溢出</span>{{ columnOverflowPx }}px
      </span>
    </div>

    <p class="window-rules" :title="ruleSummary(env.rules)">{{ ruleSummary(env.rules) }}</p>

    <details v-if="fallbackSummary.length > 0" class="window-fallbacks">
      <summary>后备内容 · {{ fallbackSummary.length }} 块</summary>
      <ul>
        <li v-for="item in fallbackSummary" :key="item.blockId">
          <button
            type="button"
            class="fallback-link"
            :data-fallback-block="item.blockId"
            @click="emit('select-block', item.blockId)"
          >{{ item.label }}</button>
          <span class="fallback-kinds">{{ item.kinds.join(' / ') }}</span>
        </li>
      </ul>
    </details>

    <div class="window-slot">
      <slot />
    </div>

    <ul v-if="listed.length > 0" class="window-findings" aria-label="本窗口的问题与说明 (点击定位版块)">
      <li v-for="(finding, i) in listed" :key="`${finding.id}-${i}`">
        <button
          type="button"
          class="finding-btn"
          :class="finding.severity === 'issue' ? 'is-issue' : 'is-note'"
          :title="finding.detail"
          :data-finding-block="findingLabel(finding.blockId)"
          @click="finding.blockId && emit('select-block', finding.blockId)"
        >
          <span class="finding-dot" aria-hidden="true"></span>
          <span class="finding-text">{{ finding.title }}</span>
          <span class="finding-severity">{{ finding.severity === 'issue' ? '问题' : '说明' }}</span>
        </button>
      </li>
    </ul>
    <p v-else class="window-clean">按当前条件未发现折行/溢出类问题。</p>
  </section>
</template>

<style scoped>
.window-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--proof-surface);
  border: 1px solid var(--proof-border);
  border-radius: var(--proof-radius);
  box-shadow: var(--proof-shadow);
  overflow: hidden;
}

.window-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px 8px;
}

.window-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.window-title h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
}

.window-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--proof-accent);
}

.window-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 11px;
  color: var(--proof-text-muted);
  font-variant-numeric: tabular-nums;
}

.metric-source {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.tag {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
}

.tag-original {
  background: #e8ecf5;
  color: #2c3a5c;
}

.tag-draft {
  background: var(--proof-accent-soft);
  color: #1d47a8;
}

.tag-muted {
  background: var(--proof-surface-2);
  color: var(--proof-text-muted);
  border: 1px solid var(--proof-border);
}

.window-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 18px;
  padding: 4px 14px 10px;
  border-bottom: 1px dashed var(--proof-border);
}

.control-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.control-label {
  font-size: 11px;
  color: var(--proof-text-muted);
  white-space: nowrap;
}

.control-group input[type='range'] {
  width: 132px;
  accent-color: var(--proof-accent);
}

.control-group-presets {
  flex-wrap: wrap;
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.chip {
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--proof-border-strong);
  background: var(--proof-surface);
  font-size: 10.5px;
  line-height: 16px;
  color: var(--proof-text-muted);
  font-variant-numeric: tabular-nums;
}

.chip:hover {
  border-color: var(--proof-accent);
  color: var(--proof-accent);
}

.chip.active {
  background: var(--proof-accent);
  border-color: var(--proof-accent);
  color: #fff;
}

.control-value {
  min-width: 48px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--proof-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.segmented {
  display: inline-flex;
  border: 1px solid var(--proof-border-strong);
  border-radius: 8px;
  overflow: hidden;
}

.segmented button {
  border: 0;
  background: var(--proof-surface);
  padding: 3px 10px;
  font-size: 11px;
  color: var(--proof-text-muted);
}

.segmented button.active {
  background: var(--proof-accent);
  color: #fff;
}

.window-status {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 14px 0;
}

.status-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  border: 1px solid transparent;
}

.status-key {
  font-size: 10px;
  opacity: 0.75;
}

.chip-ok {
  background: var(--proof-ok-soft);
  color: var(--proof-ok);
}

.chip-issue {
  background: var(--proof-issue-soft);
  color: var(--proof-issue);
  border-color: #f0cdbf;
}

.chip-note {
  background: var(--proof-note-soft);
  color: var(--proof-note);
  border-color: #eadfb0;
}

.chip-idle {
  background: var(--proof-surface-2);
  color: var(--proof-text-muted);
  border-color: var(--proof-border);
}

.window-rules {
  margin: 8px 14px 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--proof-text-muted);
  word-break: break-word;
}

.window-slot {
  padding: 12px 14px 14px;
  min-width: 0;
}

.window-fallbacks {
  margin: 6px 14px 0;
  font-size: 11px;
  color: var(--proof-note);
}

.window-fallbacks summary {
  cursor: pointer;
  font-weight: 600;
}

.window-fallbacks ul {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.window-fallbacks li {
  display: flex;
  gap: 6px;
  align-items: baseline;
  min-width: 0;
}

.fallback-link {
  border: 0;
  background: transparent;
  padding: 0;
  color: inherit;
  font-size: inherit;
  text-align: left;
  text-decoration: underline dotted;
  white-space: nowrap;
}

.fallback-kinds {
  opacity: 0.8;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.window-findings {
  list-style: none;
  margin: 0;
  padding: 8px 14px 12px;
  border-top: 1px dashed var(--proof-border);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.finding-btn {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
  font-size: 11.5px;
}

.finding-btn:hover .finding-text {
  text-decoration: underline;
}

.finding-btn.is-issue {
  color: var(--proof-issue);
}

.finding-btn.is-note {
  color: var(--proof-note);
}

.finding-severity {
  margin-left: auto;
  flex: none;
  font-size: 9.5px;
  padding: 0 5px;
  border-radius: 999px;
  border: 1px solid currentColor;
  opacity: 0.75;
  line-height: 15px;
}

.finding-dot {
  margin-top: 6px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}

.window-clean {
  margin: 0;
  padding: 8px 14px 12px;
  font-size: 11.5px;
  color: var(--proof-ok);
  border-top: 1px dashed var(--proof-border);
}
</style>
