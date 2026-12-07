<script setup lang="ts">
import { computed, ref } from 'vue'
import type { useWorkbook } from '../state/workbook'

const props = defineProps<{ wb: ReturnType<typeof useWorkbook> }>()
const wb = props.wb

const previewOpen = ref(false)
const doc = ref<{ filename: string; content: string } | null>(null)

const canExport = computed(() => !!wb.preview.value || !!wb.lastFill.value)
const summary = computed(() => {
  if (wb.lastFill.value) {
    return `上次填充 ${wb.lastFill.value.rows.length} 格（已应用）`
  }
  if (wb.preview.value) {
    return `当前试填 ${wb.preview.value.plan.targets.length} 格（尚未应用）`
  }
  return '还没有试填可导出'
})

function build(): void {
  doc.value = wb.exportDoc()
  previewOpen.value = true
}

function download(): void {
  if (!doc.value) build()
  if (!doc.value) return
  const blob = new Blob([doc.value.content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = doc.value.filename
  a.click()
  URL.revokeObjectURL(url)
}

function copy(): void {
  if (!doc.value) build()
  if (!doc.value) return
  navigator.clipboard?.writeText(doc.value.content)
}

function print(): void {
  if (!doc.value) build()
  if (!doc.value) return
  const win = window.open('', '_blank')
  if (!win) return
  win.document.write(
    `<!doctype html><meta charset="utf-8"><title>${doc.value.filename}</title>` +
      `<pre style="font:14px/1.5 ui-monospace,monospace;white-space:pre-wrap;padding:24px">${escapeHtml(
        doc.value.content,
      )}</pre>`,
  )
  win.document.close()
  win.print()
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
</script>

<template>
  <section class="panel export-panel">
    <header class="panel-head">
      <div>
        <h2>核对单</h2>
        <p class="sub">{{ summary }}</p>
      </div>
    </header>
    <p class="export-desc">
      导出后是一份独立的 Markdown：每个目标格填前、填后的公式和结果并列，遮住「填后」列就能自己核对。
      试填还没应用时导出的是「预告」，已应用时导出的是「实际结果」。
    </p>
    <div class="export-actions">
      <button class="primary" :disabled="!canExport" @click="build">生成并查看</button>
      <button class="ghost" :disabled="!canExport" @click="download">下载 .md</button>
      <button class="ghost" :disabled="!canExport" @click="copy">复制</button>
      <button class="ghost" :disabled="!canExport" @click="print">打印</button>
    </div>
    <div v-if="previewOpen && doc" class="doc-preview">
      <p class="doc-name">{{ doc.filename }}</p>
      <pre>{{ doc.content }}</pre>
    </div>
  </section>
</template>
