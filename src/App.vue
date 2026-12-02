<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import BoardCanvas from './components/BoardCanvas.vue'
import TypePanel from './components/TypePanel.vue'
import SelectedPanel from './components/SelectedPanel.vue'
import BoardPanel from './components/BoardPanel.vue'
import CutPanel from './components/CutPanel.vue'
import SessionPanel from './components/SessionPanel.vue'
import PrintableSheet from './components/PrintableSheet.vue'
import {
  state,
  restore,
  loadPreset,
  PRESETS,
  setKerf,
  setZoom,
  selectedPlacement,
  nudgePlacement,
  rotatePlacement,
  removePlacement,
} from './store'
import { allIssues, affectedPlacements } from './store'
import { drag } from './drag'

const showPrint = ref(false)
const confirmReset = ref(false)

const issueCount = computed(() => allIssues().size)
const boardCount = computed(() => state.boards.length)

onMounted(() => {
  if (!restore()) loadPreset(PRESETS[0].key)
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && showPrint.value) showPrint.value = false
    else onGlobalKey(e)
  })
})

function doReset() {
  loadPreset(state.presetKey)
  confirmReset.value = false
}

function onKerfInput(e: Event) {
  const v = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(v)) setKerf(v)
}

function doPrint() {
  window.print()
}

function isTyping(el: EventTarget | null): boolean {
  const t = el as HTMLElement | null
  if (!t) return false
  const tag = t.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable
}

/** 选中（未拖动）时的快捷键：方向键微调、R 旋转、Delete 取回 */
function onGlobalKey(e: KeyboardEvent) {
  if (isTyping(e.target) || drag.current || showPrint.value) return
  const p = selectedPlacement.value
  if (e.key === 'Escape') {
    state.selectedId = null
    return
  }
  if (!p) return
  const step = e.shiftKey ? 5 : 0.5
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault()
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
    nudgePlacement(p.id, dx, dy)
  } else if (e.key === 'r' || e.key === 'R') {
    e.preventDefault()
    rotatePlacement(p.id)
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault()
    removePlacement(p.id)
  }
}
</script>

<template>
  <div class="app">
    <header class="topbar no-print">
      <div class="brand">
        <h1>纸板排版台</h1>
        <span class="brand-sub">木刻课小牌 · 实尺寸</span>
      </div>

      <div class="topbar-group">
        <label class="field">
          <span>练习板</span>
          <select
            data-testid="preset-select"
            :value="state.presetKey"
            @change="loadPreset(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="p in PRESETS" :key="p.key" :value="p.key">{{ p.name }}</option>
          </select>
        </label>
        <label class="field">
          <span>裁条宽</span>
          <div class="input-unit">
            <input
              type="number"
              step="0.5"
              min="0"
              :value="state.kerf"
              data-testid="kerf-input"
              @change="onKerfInput"
            />
            <em>mm</em>
          </div>
        </label>
        <label class="field check">
          <span>空隙标注</span>
          <label class="check-row">
            <input v-model="state.showAllMargins" type="checkbox" data-testid="all-margins" />
            全部牌子
          </label>
        </label>
        <label class="field">
          <span>缩放</span>
          <input
            type="range"
            min="0.25"
            max="1.2"
            step="0.05"
            :value="state.zoom"
            @input="setZoom(Number(($event.target as HTMLInputElement).value))"
          />
        </label>
        <button class="btn" data-testid="print-btn" @click="showPrint = true">打印位置图</button>
        <button class="btn ghost" @click="confirmReset = true">重来</button>
      </div>
    </header>

    <div v-if="confirmReset" class="modal-mask no-print" @click.self="confirmReset = false">
      <div class="modal small">
        <h3>重新开始？</h3>
        <p>将丢掉当前布局，重新载入「{{ PRESETS.find((p) => p.key === state.presetKey)?.name }}」。</p>
        <div class="modal-actions">
          <button class="btn ghost" @click="confirmReset = false">取消</button>
          <button class="btn danger" data-testid="confirm-reset" @click="doReset">确认重来</button>
        </div>
      </div>
    </div>

    <main class="layout no-print">
      <aside class="sidebar left">
        <TypePanel />
        <SessionPanel />
        <SelectedPanel />
        <BoardPanel />
      </aside>

      <section class="workspace">
        <div class="board-tabs">
          <button
            v-for="b in state.boards"
            :key="b.id"
            class="board-tab"
            :class="{ active: state.selectedBoardId === b.id, derived: !!b.derivedFrom }"
            @click="state.selectedBoardId = b.id"
          >
            <span class="tab-name">{{ b.name }}</span>
            <span class="tab-dim">{{ b.w }}×{{ b.h }}</span>
          </button>
        </div>

        <div class="scroller">
          <BoardCanvas v-for="b in state.boards" :key="b.id" :board="b" />
          <div v-if="!boardCount" class="empty">还没有纸板</div>
        </div>

        <footer class="statusbar">
          <span class="stat">纸板 {{ boardCount }} 张</span>
          <span class="stat">牌子 {{ state.placements.length }} 块</span>
          <span class="stat" :class="{ warn: issueCount > 0 }">
            不合格 {{ issueCount }} 块
          </span>
          <span v-if="state.session" class="stat warn">
            修改中「{{ state.session.label }}」· 受影响 {{ affectedPlacements.length }}
          </span>
          <span class="stat hint">拖动移动 · R 旋转 · 方向键 0.5mm 微调 · Shift 5mm · Del 取回 · Esc 取消</span>
        </footer>
      </section>

      <aside class="sidebar right">
        <CutPanel />
      </aside>
    </main>

    <div v-if="drag.current" class="drag-ghost">
      <div class="ghost-box" :class="{ ok: drag.status?.ok, bad: drag.status && !drag.status.ok }">
        <span v-if="drag.current.moved" class="ghost-status">{{ drag.status?.text ?? '拖动中' }}</span>
      </div>
    </div>

    <div class="toasts no-print">
      <div v-for="t in state.toasts" :key="t.id" class="toast" :class="t.kind">{{ t.text }}</div>
    </div>

    <div v-if="showPrint" class="modal-mask print-mask">
      <div class="modal print-modal">
        <div class="print-actions no-print">
          <h3>打印预览 · 每张板的位置图 / 方向 / 真实尺寸</h3>
          <div>
            <button class="btn" @click="doPrint">打印</button>
            <button class="btn ghost" @click="showPrint = false">关闭</button>
          </div>
        </div>
        <PrintableSheet />
      </div>
    </div>
  </div>
</template>
