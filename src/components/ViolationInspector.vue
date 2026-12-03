<script setup lang="ts">
/**
 * 避头尾检查弹窗：
 * 把违规列与相邻列按帖纸上的物理左右关系并排摆出，
 * 跨帖时中间标出翻页处；提供定位、自动挪格、勾选合占、切换段落模式等动作。
 */
import { computed, onBeforeUnmount, onMounted } from 'vue'
import ColumnStrip from './ColumnStrip.vue'
import { adjacentColumnsOf } from '../lib/layout'
import {
  closeInspector,
  inspectViolation,
  layout,
  openViolation,
  setFocusOffset,
  setMerge,
  state,
  toggleAutoFix,
} from '../store'
import type { CharRef, Column, Violation } from '../lib/types'

interface StripItem {
  key: string
  col: Column
  role: 'main' | 'neighbor'
  caption: string
}

const v = inspectViolation

const C = computed(() => state.settings.colsPerSheet)

function captionFor(col: Column, roleText: string): string {
  const page = Math.floor(col.index / C.value) + 1
  const inPage = (col.index % C.value) + 1
  return `第${page}帖 · 右起第${inPage}列（全局第${col.index + 1}列）${roleText ? `\n${roleText}` : ''}`
}

/** 按物理位置（屏幕左→右 = 列序号降序）排列相邻两列 */
const strips = computed<StripItem[]>(() => {
  const violation = v.value
  if (!violation) return []
  const { main, neighbor } = adjacentColumnsOf(layout.value, violation)
  if (violation.kind === 'head') {
    // 违规列 K 的前一列 K-1 在它右边 -> 屏幕上 [本列 K][前一列 K-1]
    const items: StripItem[] = [
      { key: 'main', col: main, role: 'main', caption: captionFor(main, '▲ 违规列') },
    ]
    if (neighbor) {
      items.push({ key: 'neighbor', col: neighbor, role: 'neighbor', caption: captionFor(neighbor, '相邻前一列 · 右邻') })
    }
    return items
  }
  // tail：后一列 K+1 在违规列左边 -> 屏幕上 [后一列 K+1][本列 K]
  const items: StripItem[] = []
  if (neighbor) {
    items.push({ key: 'neighbor', col: neighbor, role: 'neighbor', caption: captionFor(neighbor, '相邻后一列 · 左邻') })
  }
  items.push({ key: 'main', col: main, role: 'main', caption: captionFor(main, '▲ 违规列') })
  return items
})

const boundaryLabel = computed(() => {
  const violation = v.value
  if (!violation) return '列界'
  if (violation.acrossPage && violation.neighborColIndex !== null) {
    const neighborPage = Math.floor(violation.neighborColIndex / C.value) + 1
    const mainPage = violation.pageIndex + 1
    return `翻帖处 第${neighborPage}帖↔第${mainPage}帖`
  }
  return '列界'
})

const isPunctViolation = computed(() => {
  const violation = v.value
  return !!violation && (violation.char.cls === 'punct-stop' || violation.char.cls === 'punct-comma')
})
const isQuoteTail = computed(() => v.value?.kind === 'tail')

function onCharClick(ch: CharRef) {
  setFocusOffset(ch.offset)
  closeInspector()
}

function onStripViolation(violation: Violation) {
  openViolation(violation.key)
}

function locateInPreview() {
  const violation = v.value
  if (!violation) return
  setFocusOffset(violation.char.offset)
  closeInspector()
}

function runAutoFix() {
  toggleAutoFix(true)
}

function revertAutoFix() {
  toggleAutoFix(false)
}

function enablePunctMerge() {
  setMerge('punctAttach', true)
}
function enableQuoteMerge() {
  setMerge('quoteAttach', true)
}
function switchParagraphMode() {
  state.settings.paragraphMode =
    state.settings.paragraphMode === 'new-column' ? 'continue' : 'new-column'
}

function jumpToRemaining() {
  const first = layout.value.violations[0]
  if (first) openViolation(first.key)
  else closeInspector()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') closeInspector()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="modal-overlay" @click.self="closeInspector">
    <div class="modal" role="dialog" aria-modal="true" aria-label="列首列尾限制检查">
      <div class="modal__header">
        <h3>列首列尾限制检查</h3>
        <button type="button" class="modal__close" aria-label="关闭" @click="closeInspector">✕</button>
      </div>

      <div class="modal__body">
        <!-- 违规仍在 -->
        <template v-if="v">
          <div class="violation-rule-banner">
            <span class="violation-rule-banner__char">{{ v.char.ch }}</span>
            <div>
              <p><b>{{ v.rule }}</b></p>
              <p class="meta">
                原稿第 {{ v.char.seq + 1 }} 字 · raw offset {{ v.char.offset }} ·
                {{ v.kind === 'head' ? '该格位于一列最上头' : '该格位于一列最底下' }}
                <span v-if="v.acrossPage"> · 这条正好卡在换页处</span>
              </p>
            </div>
          </div>

          <div class="adj-title">相邻两列在帖纸上的实际摆法（按右起方向还原）</div>
          <div class="adj-row">
            <template v-for="(item, idx) in strips" :key="item.key">
              <div class="adj-col" :class="{ 'adj-col--main': item.role === 'main' }">
                <ColumnStrip
                  :column="item.col"
                  :cell-size="30"
                  :violations="layout.violations"
                  :focus-offset="state.focusOffset"
                  @char-click="onCharClick"
                  @violation-click="onStripViolation"
                />
                <div class="adj-col__caption" style="white-space: pre-line">{{ item.caption }}</div>
              </div>
              <div v-if="idx === 0 && strips.length === 2" class="adj-boundary">
                <span class="adj-boundary__line"></span>
                <span class="adj-boundary__label">{{ boundaryLabel }}</span>
              </div>
            </template>
          </div>

          <p class="adj-hint">
            红圈即按简化避头尾规则「塞不下去」的位置。点圈可在相邻列之间跳转查看；
            也可以让引擎自动调整列界，或改用合占 / 段落排法从根源消解。
          </p>

          <div class="quick-fix">
            <span class="quick-fix__label">快速处理：</span>
            <button type="button" class="btn btn--sm btn--print" @click="runAutoFix">按规则自动挪格</button>
            <button
              v-if="isPunctViolation"
              type="button"
              class="btn btn--sm"
              :disabled="state.settings.merges.punctAttach"
              @click="enablePunctMerge"
            >
              {{ state.settings.merges.punctAttach ? '✓ 标点附前字已开' : '开启标点附前字' }}
            </button>
            <button
              v-if="isQuoteTail"
              type="button"
              class="btn btn--sm"
              :disabled="state.settings.merges.quoteAttach"
              @click="enableQuoteMerge"
            >
              {{ state.settings.merges.quoteAttach ? '✓ 引号随字已开' : '开启引号随字' }}
            </button>
            <button type="button" class="btn btn--sm" @click="switchParagraphMode">
              {{ state.settings.paragraphMode === 'new-column' ? '段落改为接续排版' : '段落改为另起一列' }}
            </button>
            <button type="button" class="btn btn--sm btn--ghost" @click="locateInPreview">在预览中定位此字</button>
          </div>
        </template>

        <!-- 违规已被当前排法消解 -->
        <template v-else>
          <div class="resolved-box">
            <div class="resolved-box__icon">✓</div>
            <h4>这处限制已经不在当前排法里了</h4>
            <p v-if="state.autoFix && layout.repairNotes.length">
              自动挪格说明：{{ layout.repairNotes.join('；') }}
            </p>
            <p v-else>
              当前的合占 / 段落设置已经把该字安排到合规位置。现在全帖还剩
              <b style="color: var(--vermilion)">{{ layout.violations.length }}</b> 处圈注。
            </p>
            <div v-if="state.autoFix" style="margin-top:14px">
              <button type="button" class="btn btn--sm btn--ghost" @click="revertAutoFix">恢复原始排法（重新圈出）</button>
            </div>
            <div v-if="layout.violations.length > 0" style="margin-top:10px">
              <button type="button" class="btn btn--sm btn--print" @click="jumpToRemaining">
                查看剩下的 {{ layout.violations.length }} 处
              </button>
            </div>
          </div>
        </template>
      </div>

      <div class="modal__footer">
        <button type="button" class="btn" @click="closeInspector">关闭</button>
        <button v-if="v" type="button" class="btn btn--primary" @click="locateInPreview">定位到格子</button>
      </div>
    </div>
  </div>
</template>
