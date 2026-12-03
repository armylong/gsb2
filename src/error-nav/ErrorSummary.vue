<script setup lang="ts">
/**
 * ErrorSummary —— 表单顶部的错误摘要面板（通用，与业务无关）。
 * 每一条都是按钮：点击/回车即调用 hub.locate 完成
 * 「切步骤 + 展开折叠 + 聚焦字段」。
 */
import { computed } from 'vue'
import type { ComponentPublicInstance } from 'vue'
import type { ErrorHub } from './ErrorHub'
import type { Issue } from './types'

const props = defineProps<{
  hub: ErrorHub
  /** 标题中对问题数量的措辞，默认「项问题」 */
  noun?: string
}>()

/** 函数式 ref：面板挂载时立即把标题元素登记给 hub，卸载时清空 */
function setHeadingEl(el: Element | ComponentPublicInstance | null): void {
  props.hub.registerSummaryHeading(el instanceof HTMLElement ? el : null)
}

const total = computed(() => props.hub.issues.value.length)
const position = computed(() => {
  const i = props.hub.cursorIndex.value
  return i >= 0 ? `${i + 1} / ${total.value}` : `${total.value} 项`
})

function onKeydown(e: KeyboardEvent): void {
  // 摘要列表内的上下方向键也能移动游标（按钮自身 Tab/Enter 照常可用）
  const inList = (e.target as HTMLElement).closest?.('.error-summary__list')
  if (e.key === 'ArrowDown' && inList) {
    e.preventDefault()
    void props.hub.goRelative(1)
  } else if (e.key === 'ArrowUp' && inList) {
    e.preventDefault()
    void props.hub.goRelative(-1)
  }
}

function itemLabel(issue: Issue, index: number): string {
  const message = issue.message.replace(/[。！？\s]+$/, '')
  return `第 ${index + 1} 项${issue.location ? `，${issue.location}` : ''}：${message}。按回车定位到该字段`
}
</script>

<template>
  <section
    v-if="hub.summaryOpen.value"
    class="error-summary"
    aria-labelledby="error-summary-title"
    @keydown="onKeydown"
  >
    <div class="error-summary__head">
      <h2
        id="error-summary-title"
        :ref="setHeadingEl"
        class="error-summary__title"
        tabindex="-1"
      >
        <span class="error-summary__badge" aria-hidden="true">!</span>
        提交前还需处理 {{ total }} 项{{ noun ?? '问题' }}
        <span v-if="hub.pendingCount.value > 0" class="error-summary__checking" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span>
          {{ hub.pendingCount.value }} 项本地模拟检查进行中…
        </span>
      </h2>
      <p class="error-summary__hint">
        点击任意一条（或 Tab 到条目后按回车）即可回到对应步骤、展开折叠区域并把焦点放到该字段。
      </p>
    </div>

    <ol class="error-summary__list">
      <li v-for="(issue, index) in hub.issues.value" :key="issue.id">
        <button
          type="button"
          class="error-summary__item"
          :class="{ 'is-active': hub.activeIssueId.value === issue.id }"
          :aria-label="itemLabel(issue, index)"
          @click="hub.locate(issue)"
        >
          <span class="error-summary__index" aria-hidden="true">{{ index + 1 }}</span>
          <span class="error-summary__text">
            <span v-if="issue.location" class="error-summary__location">{{ issue.location }}</span>
            <span class="error-summary__message">{{ issue.message }}</span>
            <span v-if="issue.source === 'async'" class="error-summary__tag">延迟检查</span>
          </span>
          <span class="error-summary__go" aria-hidden="true">定位 →</span>
        </button>
      </li>
    </ol>

    <div class="error-summary__toolbar">
      <button
        type="button"
        class="btn btn--ghost btn--small"
        :disabled="!hub.canPrev.value"
        @click="hub.goRelative(-1)"
      >
        ↑ 上一项
      </button>
      <span class="error-summary__position" aria-live="polite">当前位置 {{ position }}</span>
      <button
        type="button"
        class="btn btn--primary btn--small"
        :disabled="!hub.canNext.value"
        @click="hub.goRelative(1)"
      >
        下一项 ↓
      </button>
    </div>
  </section>
</template>
