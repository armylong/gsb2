<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Finding, ReportModel } from '@/engine/types'
import { describePlacement } from '@/engine/labels'

const props = defineProps<{
  report: ReportModel
  open: boolean
}>()

const emit = defineEmits<{
  close: []
  download: []
  print: []
}>()

const activeWindow = ref<'A' | 'B'>('A')

const active = computed(
  () => props.report.windows.find((window) => window.windowId === activeWindow.value) ?? props.report.windows[0],
)

const issueTotal = computed(() =>
  props.report.windows.reduce(
    (sum, window) => sum + window.findings.filter((item) => item.severity === 'issue').length,
    0,
  ),
)
const noteTotal = computed(() =>
  props.report.windows.reduce(
    (sum, window) => sum + window.findings.filter((item) => item.severity === 'note').length,
    0,
  ),
)

function findingsFor(findingList: Finding[], blockId: string): Finding[] {
  return findingList.filter((item) => item.blockId === blockId)
}

interface CompareLine {
  blockId: string
  label: string
  a: string
  b: string
  diverged: boolean
}

const compareLines = computed<CompareLine[]>(() =>
  props.report.comparison.map((entry) => {
    const fmt = (row: typeof entry.a) =>
      row ? `${describePlacement(row.placement)} · y=${row.yPx}px · ${row.widthPx}×${row.heightPx}px` : '—'
    const diverged =
      !!entry.a &&
      !!entry.b &&
      (entry.a.placement.status !== entry.b.placement.status ||
        Math.abs(entry.a.yPx - entry.b.yPx) > 1 ||
        entry.a.heightPx !== entry.b.heightPx)
    return {
      blockId: entry.blockId,
      label: entry.label,
      a: fmt(entry.a),
      b: fmt(entry.b),
      diverged,
    }
  }),
)
</script>

<template>
  <div v-if="open" class="checklist-overlay" role="dialog" aria-modal="true" aria-label="图文核对单">
    <div class="checklist-dialog">
      <header class="checklist-head">
        <div>
          <h2>{{ report.title }}</h2>
          <p class="checklist-meta">
            模式 {{ report.modeLabel }} · 修改稿版本 r{{ report.revision }} · {{ report.windows.length }} 个窗口
          </p>
        </div>
        <div class="checklist-actions">
          <button type="button" class="btn btn-primary" data-action="download-checklist" @click="emit('download')">
            下载 HTML
          </button>
          <button type="button" class="btn" data-action="print-checklist" @click="emit('print')">打印</button>
          <button type="button" class="btn" data-action="close-checklist" @click="emit('close')">关闭</button>
        </div>
      </header>

      <div class="checklist-summary">
        <span class="summary-chip chip-issue">问题 {{ issueTotal }}</span>
        <span class="summary-chip chip-note">说明 {{ noteTotal }}</span>
        <span class="summary-chip chip-ok">已覆盖版块 {{ report.comparison.length }}</span>
      </div>

      <nav class="checklist-tabs" aria-label="核对单窗口切换">
        <button
          v-for="window in report.windows"
          :key="window.windowId"
          type="button"
          :class="{ active: activeWindow === window.windowId }"
          @click="activeWindow = window.windowId"
        >{{ window.windowId }} 窗</button>
      </nav>

      <div v-if="active" class="checklist-body">
        <section class="checklist-window">
          <h3>{{ active.windowLabel }}</h3>
          <dl class="window-cond">
            <dt>内容来源</dt><dd>{{ active.sourceLabel }}</dd>
            <dt>主题</dt><dd>{{ active.themeLabel }}</dd>
            <dt>正文宽度</dt><dd>{{ active.env.bodyWidthPx }}px</dd>
            <dt>阅读字号</dt><dd>{{ active.env.baseFontSizePx }}px</dd>
            <dt>规则</dt><dd>{{ active.rulesSummary }}</dd>
            <dt>位置来源</dt><dd>{{ active.measurement.source === 'dom' ? '浏览器实测' : '版式估算' }}</dd>
          </dl>

          <table class="block-table">
            <thead>
              <tr>
                <th>版块</th><th>落位</th><th>位置 / 尺寸</th><th>字号</th><th>后备内容</th><th>问题</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in active.rows" :key="row.blockId" :class="`row-${row.placement.status}`">
                <td>
                  <code>{{ row.blockId }}</code>
                  <div class="row-label">{{ row.label }}</div>
                  <div class="row-kind">#{{ row.ordinal }} · {{ row.kindLabel }}</div>
                </td>
                <td class="row-status">{{ describePlacement(row.placement) }}</td>
                <td class="row-geom">
                  {{ row.xPx }}, {{ row.yPx }}px<br />{{ row.widthPx }}×{{ row.heightPx }}px
                </td>
                <td>{{ row.effectiveFontPx }}px</td>
                <td>
                  <ul v-if="row.fallbacks.length" class="fallback-list">
                    <li v-for="(fallback, i) in row.fallbacks" :key="i">{{ fallback.detail }}</li>
                  </ul>
                  <span v-else class="none">—</span>
                </td>
                <td>
                  <ul v-if="findingsFor(active.findings, row.blockId).length" class="finding-list">
                    <li
                      v-for="finding in findingsFor(active.findings, row.blockId)"
                      :key="finding.id"
                      :class="finding.severity"
                    >{{ finding.title }}</li>
                  </ul>
                  <span v-else class="none">—</span>
                </td>
              </tr>
            </tbody>
          </table>

          <h4>问题与说明</h4>
          <ul class="finding-list finding-list-lg">
            <li
              v-for="finding in active.findings"
              :key="finding.id"
              :class="finding.severity"
            >
              <strong>{{ finding.title }}</strong>
              <p>{{ finding.detail }}</p>
            </li>
            <li v-if="active.findings.length === 0" class="none">未发现折行/溢出类问题。</li>
          </ul>
        </section>

        <section class="checklist-compare">
          <h3>两窗对照</h3>
          <table class="compare-table">
            <thead>
              <tr><th>版块</th><th>A 窗</th><th>B 窗</th></tr>
            </thead>
            <tbody>
              <tr v-for="line in compareLines" :key="line.blockId" :class="{ diverged: line.diverged }">
                <td><code>{{ line.blockId }}</code><div class="row-label">{{ line.label }}</div></td>
                <td>{{ line.a }}</td>
                <td>{{ line.b }}</td>
              </tr>
            </tbody>
          </table>
          <p class="compare-hint">标黄的表示两窗落位不同; 位置数据来自各自窗口的实测 (若未测量则为估算)。</p>
        </section>
      </div>

      <p class="checklist-foot">
        导出文件自带样式与内联图片, 断网可看; 图片为内联 data URI, 不发起外部请求。
      </p>
    </div>
  </div>
</template>

<style scoped>
.checklist-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 28px 16px;
  background: rgba(18, 22, 28, 0.45);
  overflow: auto;
}

.checklist-dialog {
  width: min(1080px, 100%);
  background: var(--proof-surface);
  border-radius: 16px;
  box-shadow: 0 20px 60px rgba(10, 14, 20, 0.3);
  padding: 18px 22px 22px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.checklist-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.checklist-head h2 {
  margin: 0;
  font-size: 17px;
}

.checklist-meta {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: var(--proof-text-muted);
}

.checklist-actions {
  display: flex;
  gap: 6px;
}

.btn {
  border: 1px solid var(--proof-border-strong);
  background: var(--proof-surface);
  border-radius: 8px;
  padding: 5px 12px;
  font-size: 12px;
}

.btn-primary {
  background: var(--proof-accent);
  border-color: var(--proof-accent);
  color: #fff;
}

.checklist-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.summary-chip {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
}

.chip-issue { background: var(--proof-issue-soft); color: var(--proof-issue); }
.chip-note { background: var(--proof-note-soft); color: var(--proof-note); }
.chip-ok { background: var(--proof-ok-soft); color: var(--proof-ok); }

.checklist-tabs {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--proof-border);
}

.checklist-tabs button {
  border: 0;
  background: transparent;
  padding: 6px 14px;
  font-size: 12px;
  color: var(--proof-text-muted);
  border-bottom: 2px solid transparent;
}

.checklist-tabs button.active {
  color: var(--proof-accent);
  border-bottom-color: var(--proof-accent);
  font-weight: 600;
}

.checklist-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.checklist-window h3,
.checklist-compare h3 {
  margin: 0 0 8px;
  font-size: 14px;
}

.checklist-window h4 {
  margin: 16px 0 6px;
  font-size: 12.5px;
}

.window-cond {
  display: grid;
  grid-template-columns: max-content 1fr max-content 1fr;
  gap: 3px 10px;
  margin: 0 0 12px;
  font-size: 11.5px;
}

.window-cond dt {
  color: var(--proof-text-muted);
}

.window-cond dd {
  margin: 0;
}

.block-table,
.compare-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11.5px;
}

.block-table th,
.block-table td,
.compare-table th,
.compare-table td {
  border: 1px solid var(--proof-border);
  padding: 5px 7px;
  text-align: left;
  vertical-align: top;
}

.block-table thead th,
.compare-table thead th {
  background: var(--proof-surface-2);
  font-size: 11px;
  color: var(--proof-text-muted);
}

.row-label {
  font-weight: 600;
}

.row-kind {
  font-size: 10px;
  color: var(--proof-text-muted);
}

.row-status {
  font-weight: 600;
}

.row-rendered .row-status { color: var(--proof-ok); }
.row-pushed .row-status { color: #a0521a; }
.row-hidden .row-status { color: var(--proof-issue); }

.row-geom {
  font-variant-numeric: tabular-nums;
}

.fallback-list,
.finding-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.fallback-list li {
  color: var(--proof-note);
}

.finding-list li.issue {
  color: var(--proof-issue);
}

.finding-list li.note {
  color: var(--proof-note);
}

.finding-list-lg li {
  padding: 7px 9px;
  border-radius: 8px;
  background: var(--proof-surface-2);
}

.finding-list-lg li.issue {
  background: var(--proof-issue-soft);
}

.finding-list-lg li.note {
  background: var(--proof-note-soft);
}

.finding-list-lg p {
  margin: 3px 0 0;
  color: var(--proof-text);
  font-size: 11.5px;
}

.none {
  color: var(--proof-text-muted);
}

.compare-table tr.diverged td {
  background: #fff8e8;
}

.compare-hint,
.checklist-foot {
  margin: 6px 0 0;
  font-size: 11px;
  color: var(--proof-text-muted);
}
</style>
