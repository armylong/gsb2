<script setup lang="ts">
import { annotations, removeAnnotation } from '../stores/annotations'
import { ui } from '../stores/ui'
import { locateAnnotation } from '../actions/session'
import type { Annotation } from '../types'

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function onDelete(ann: Annotation, e: MouseEvent): void {
  e.stopPropagation()
  removeAnnotation(ann.id)
}
</script>

<template>
  <aside class="side-panel" aria-label="标注列表与操作指引">
    <div class="panel-head">
      <div class="panel-title">
        <h2>标注列表</h2>
        <span class="panel-count">{{ annotations.length }} 条</span>
      </div>
      <button
        type="button"
        class="icon-btn"
        aria-label="关闭演示面板（会收起工具条）"
        title="关闭面板"
        @click="ui.panelOpen = false"
      >
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
          <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
        </svg>
      </button>
    </div>

    <div class="panel-body">
      <section class="panel-card">
        <h3 class="panel-card-title">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M8 1.5 14 6h-3v6H5V6H2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
          </svg>
          标注会回到原文
        </h3>
        <p class="panel-hint">
          点任意一条，页面会展开它所在的折叠说明、滚动到原文并高亮；若该标注在折叠段落里，会先展开再定位。
        </p>

        <p v-if="annotations.length === 0" class="empty-list">
          还没有标注。在左侧练习稿里拖选一段文字，点工具条上的「标注」试试。
        </p>

        <ul v-else class="ann-list">
          <li
            v-for="ann in annotations"
            :key="ann.id"
            class="ann-item"
            :class="{
              'is-active': ui.activeAnnotationId === ann.id,
              'is-flash': ui.flashAnnotationId === ann.id
            }"
          >
            <button
              type="button"
              class="ann-locate"
              :aria-label="`定位到标注：${normalize(ann.text).slice(0, 24)}`"
              @click="locateAnnotation(ann.id)"
            >
              <span class="ann-rail" :class="`hl-${ann.color}`" aria-hidden="true"></span>
              <span class="ann-content">
                <span class="ann-text">{{ normalize(ann.text) }}</span>
                <span class="ann-meta">
                  <span class="ann-loc">{{ ann.loc }}</span>
                  <span class="ann-time">{{ formatTime(ann.createdAt) }}</span>
                </span>
              </span>
            </button>
            <button
              type="button"
              class="ann-delete"
              aria-label="删除这条标注"
              title="删除标注"
              @click="onDelete(ann, $event)"
            >
              <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
                <path
                  d="M3 5h14M8 5V3.5A1.5 1.5 0 0 1 9.5 2h1A1.5 1.5 0 0 1 12 3.5V5m2 0v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </button>
          </li>
        </ul>
      </section>

      <section class="panel-card">
        <h3 class="panel-card-title">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <rect x="1.5" y="3" width="13" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.4" />
            <path d="M4 6h8M4 9h5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          </svg>
          键盘与手势
        </h3>
        <ul class="kbd-list">
          <li><kbd>Shift</kbd> + <kbd>↑ ↓ ← →</kbd><span>键盘选字（先点一下正文）</span></li>
          <li><kbd>Alt</kbd> + <kbd>T</kbd><span>唤起 / 聚焦工具条</span></li>
          <li><kbd>Alt</kbd> + <kbd>A</kbd><span>直接标注当前选区</span></li>
          <li><kbd>Tab</kbd> + <kbd>Enter</kbd><span>进入工具条并执行动作</span></li>
          <li><kbd>Esc</kbd><span>取消并把焦点还给原文</span></li>
        </ul>
        <p class="panel-hint">
          触屏：长按出选区或拖动原生手柄时不会弹条，松手选定后工具条才出现。
        </p>
      </section>

      <section class="panel-card checklist-card">
        <h3 class="panel-card-title">本次演示覆盖</h3>
        <ol class="check-list">
          <li>真实选区 + 跨行贴附，标注后可找回原文</li>
          <li>页面滚动 / 框内滚动，边界按当前栏裁剪链计算</li>
          <li>靠边翻转方向，空间挤光时底部停靠退路</li>
          <li>键盘选字、唤起、标注、Esc 与焦点归还</li>
          <li>手柄 / 长按等待选定；点别处、折折叠、关面板即收起</li>
          <li>列表跳转、折叠先展开、窄两层滚动与底部跨行样例</li>
        </ol>
      </section>
    </div>
  </aside>
</template>
