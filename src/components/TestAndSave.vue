<script setup lang="ts">
import { computed, ref } from 'vue'
import type { DemoStore, Row } from '../store'

const props = defineProps<{ store: DemoStore }>()
const s = props.store

const message = ref<{ tone: 'good' | 'critical' | 'warning'; text: string } | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)

function notify(tone: 'good' | 'critical' | 'warning', text: string) {
  message.value = { tone, text }
  window.setTimeout(() => {
    if (message.value?.text === text) message.value = null
  }, 6000)
}

function download() {
  const json = s.save()
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  a.href = url
  a.download = `calibration-${stamp}.json`
  a.click()
  URL.revokeObjectURL(url)
  notify('good', '已保存一次标定，含样本、排除项与测试点。')
}

function onPickFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    const result = s.open(String(reader.result ?? ''))
    if (result.ok) {
      notify('good', `已重新打开 ${file.name}，样本、排除项与测试点已恢复。`)
    } else {
      notify('critical', result.error)
    }
  }
  reader.onerror = () => notify('critical', '文件读取失败。')
  reader.readAsText(file)
  input.value = ''
}

function reopenLocal() {
  const ok = s.loadFromStorage()
  notify(ok ? 'good' : 'warning', ok ? '已从浏览器本地存储重新打开上次标定。' : '浏览器里还没有保存过的标定。')
}

const testRows = computed<Row[]>(() => s.testRows)
const unmeasured = computed(() => testRows.value.filter((r) => !r.captured).length)

const calAfter = computed(() => s.calSummary)
const testAfter = computed(() => s.testSummary)
const calRaw = computed(() => s.calBefore)
const testRaw = computed(() => s.testBefore)

function fmt(v: number, digits = 1): string {
  return v.toFixed(digits)
}
</script>

<template>
  <section class="panel card" aria-label="测试点检查与保存">
    <header class="card-head">
      <div>
        <h2 class="panel-title">没参加标定的测试点</h2>
        <p class="panel-sub">这几个点不进入拟合，只用来检查标定管不管用。</p>
      </div>
      <span class="chip">{{ testRows.length - unmeasured }} / {{ testRows.length }} 已测</span>
    </header>

    <div class="body">
      <div class="test-actions">
        <button class="btn btn-primary" @click="s.measureAllTests()">测量全部测试点</button>
        <button
          v-for="row in testRows"
          :key="row.id"
          class="btn btn-sm"
          @click="s.measureTest(row.id)"
        >
          测 {{ row.label }}
        </button>
      </div>

      <div class="scorecards">
        <div class="score">
          <h3 class="section-label">标定前 · 残余误差</h3>
          <p class="score-row">
            <span class="score-label">标定样本</span>
            <b>{{ calRaw.count > 0 ? fmt(calRaw.rms) : '—' }}</b>
            <span class="score-unit">RMS</span>
          </p>
          <p class="score-row">
            <span class="score-label">测试点</span>
            <b>{{ testRaw.count > 0 ? fmt(testRaw.rms) : '—' }}</b>
            <span class="score-unit">RMS</span>
          </p>
        </div>
        <div class="score">
          <h3 class="section-label">标定后 · 剩余误差</h3>
          <p class="score-row">
            <span class="score-label">标定样本</span>
            <b :class="{ good: calAfter.count > 0 && calAfter.rms < 3 }">{{ calAfter.count > 0 ? fmt(calAfter.rms) : '—' }}</b>
            <span class="score-unit">RMS / 最大 {{ calAfter.count > 0 ? fmt(calAfter.max) : '—' }}</span>
          </p>
          <p class="score-row">
            <span class="score-label">测试点</span>
            <b :class="{ good: testAfter.count > 0 && testAfter.rms < 3 }">{{ testAfter.count > 0 ? fmt(testAfter.rms) : '—' }}</b>
            <span class="score-unit">RMS / 最大 {{ testAfter.count > 0 ? fmt(testAfter.max) : '—' }}</span>
          </p>
        </div>
      </div>

      <p class="note" :class="{ warn: testAfter.count > 0 && testAfter.rms > 3 }">
        测试点的误差反映的是“没被采样覆盖的位置”的准确度。样本拟合得很好、测试点却偏大，说明采样点不够或分布不好。
      </p>

      <div class="save-block">
        <h3 class="section-label">保存 / 重新打开</h3>
        <div class="save-actions">
          <button class="btn" @click="download">保存为 JSON</button>
          <button class="btn" @click="fileInput?.click()">打开 JSON 文件</button>
          <button class="btn btn-ghost" @click="reopenLocal">从本地存储打开</button>
          <input ref="fileInput" type="file" accept="application/json,.json" class="sr-only" @change="onPickFile" />
        </div>
        <p class="save-status">
          <template v-if="s.savedAt">上次保存：{{ new Date(s.savedAt).toLocaleString('zh-CN', { hour12: false }) }}</template>
          <template v-else>尚未保存。</template>
          <span v-if="s.dirty" class="dirty">· 有未保存的改动</span>
        </p>
      </div>

      <output v-if="message" class="toast" :class="`toast-${message.tone}`">{{ message.text }}</output>
    </div>
  </section>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
}

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px 0;
}

.body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 10px 14px 14px;
}

.test-actions,
.save-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.scorecards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 10px;
}

.score {
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.score-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 3px 0 0;
  font-size: 13px;
}

.score-label {
  flex: 1;
  color: var(--text-secondary);
}

.score-row b {
  font-size: 19px;
  font-variant-numeric: tabular-nums;
}

.score-row b.good {
  color: var(--ok-text);
}

.score-unit {
  font-size: 10.5px;
  color: var(--text-muted);
}

.note {
  margin: 0;
}

.save-block {
  border-top: 1px solid var(--border);
  padding-top: 10px;
}

.save-status {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.dirty {
  color: var(--bad-text);
}

.toast {
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  font-size: 12.5px;
}

.toast-good {
  background: var(--good-wash);
  color: var(--text-primary);
}

.toast-critical {
  background: var(--critical-wash);
  color: var(--text-primary);
}

.toast-warning {
  background: var(--warn-wash);
  color: var(--text-primary);
}
</style>
