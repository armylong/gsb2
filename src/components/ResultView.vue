<script setup lang="ts">
import { useStore } from '../store'

const store = useStore()

function downloadResult(): void {
  const result = store.savedResult
  if (!result) return
  const blob = new Blob([result.text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `merged-${result.fileName}`
  a.click()
  URL.revokeObjectURL(url)
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN')
}
</script>

<template>
  <section class="result-view">
    <template v-if="store.savedResult">
      <div class="panel-head">
        <div>
          <h2>合并结果（独立文件）</h2>
          <p class="muted">
            这份结果与练习状态分开保存；切换练习再回来仍可查看。生成时间：
            {{ formatTime(store.savedResult.createdAt) }}，共人工处理
            {{ store.savedResult.conflictCount }} 个冲突块。
          </p>
        </div>
        <div class="nav-keys">
          <button class="btn btn-primary" @click="downloadResult">下载 .md 文件</button>
          <button class="btn" @click="store.resetPractice()">重置本练习，重新开始</button>
        </div>
      </div>

      <article class="result-doc">
        <div class="result-doc-head">
          <span class="chip chip-file">merged-{{ store.savedResult.fileName }}</span>
        </div>
        <pre class="result-text">{{ store.savedResult.text }}</pre>
      </article>
    </template>

    <template v-else>
      <div class="empty-result">
        <h2>还没有生成合并结果</h2>
        <p class="muted">请先在工作台解决全部冲突，并在「最终对比与确认」页确认。</p>
        <button class="btn btn-primary" @click="store.setTab('merge')">前往合并工作台</button>
      </div>
    </template>
  </section>
</template>
