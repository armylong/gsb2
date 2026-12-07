<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import CanvasBoard from './components/CanvasBoard.vue'
import ReferencePanel from './components/ReferencePanel.vue'
import CheckPanel from './components/CheckPanel.vue'
import ExportDialog from './components/ExportDialog.vue'
import { SCENE_PRESETS } from './core/scenes'
import {
  board,
  loadScene,
  resetToOriginal,
  undo,
  redo,
  canUndo,
  canRedo,
  deleteEdge,
} from './core/store'

const exportOpen = ref(false)

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable
}

function onGlobalKey(e: KeyboardEvent): void {
  if (isTypingTarget(e.target)) return
  const mod = e.metaKey || e.ctrlKey
  const key = e.key.toLowerCase()
  if (mod && key === 'z') {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
    return
  }
  if (mod && key === 'y') {
    e.preventDefault()
    redo()
    return
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (board.selection?.kind === 'edge') {
      e.preventDefault()
      deleteEdge(board.selection.id)
    }
  }
}

onMounted(() => window.addEventListener('keydown', onGlobalKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKey))
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="26" height="26">
            <line x1="2" y1="20" x2="30" y2="20" stroke="#fff" stroke-width="1.6" stroke-dasharray="3 3" opacity="0.85"/>
            <circle cx="7" cy="20" r="2.4" fill="#93c5fd"/>
            <circle cx="25" cy="20" r="2.4" fill="#fca5a5"/>
            <path d="M16 6 L16 26 M16 10 L7 20 M16 10 L25 20" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>
          </svg>
        </span>
        <div class="brand-text">
          <h1>两点透视练习画板</h1>
          <small>挪水平线 · 对消失点 · 查错边 · 整组修正</small>
        </div>
      </div>

      <nav class="scene-switch" aria-label="内置样稿">
        <button
          v-for="p in SCENE_PRESETS"
          :key="p.id"
          class="scene-btn"
          :class="{ active: board.sceneId === p.id }"
          :title="p.brief"
          @click="loadScene(p.id)"
        >
          {{ p.name }}
        </button>
      </nav>

      <div class="top-actions">
        <div class="history-group">
          <button class="top-btn" :disabled="!canUndo()" title="撤销（Ctrl/⌘+Z）" @click="undo">
            <span class="btn-ico">↶</span> 撤销
          </button>
          <button class="top-btn" :disabled="!canRedo()" title="重做（Ctrl/⌘+Shift+Z）" @click="redo">
            <span class="btn-ico">↷</span> 重做
          </button>
        </div>
        <label class="toggle-pill" :class="{ on: board.snap }" title="端点吸附（仅影响实际拖动）">
          <input type="checkbox" v-model="board.snap" />
          <span class="pill-track"><span class="pill-knob" /></span>
          <span class="pill-text">吸附</span>
        </label>
        <label class="toggle-pill" :class="{ on: board.showOriginal }" title="把原始草图以虚线叠加在当前调整上">
          <input type="checkbox" v-model="board.showOriginal" />
          <span class="pill-track"><span class="pill-knob" /></span>
          <span class="pill-text">原图对照</span>
        </label>
        <button class="top-btn" title="恢复当前样稿的原始草图（可撤销）" @click="resetToOriginal">
          重置样稿
        </button>
        <button class="export-top-btn" @click="exportOpen = true">
          <svg viewBox="0 0 24 24" width="15" height="15"><path d="M12 3v11m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          导出练习图
        </button>
      </div>
    </header>

    <main class="workspace">
      <CanvasBoard class="canvas-area" />
      <aside class="side-panel">
        <div class="side-scroll">
          <ReferencePanel />
          <CheckPanel />
          <p class="side-foot">
            所有数据仅保存在本页内存中，刷新即回到内置样稿；导出的练习图为独立 HTML。
          </p>
        </div>
      </aside>
    </main>

    <ExportDialog :open="exportOpen" @close="exportOpen = false" />

    <transition name="toast-fade">
      <div v-if="board.toastMsg" class="toast">{{ board.toastMsg }}</div>
    </transition>
  </div>
</template>

<style>
/* 全局布局样式（含 CanvasBoard 内 SVG 类的样式，见 styles.css 同文件补充） */
.app-shell {
  height: 100dvh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #e8ecf3;
}
.topbar {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 0 16px;
  min-height: 58px;
  background: linear-gradient(180deg, #1e293b, #172033);
  color: #e2e8f0;
  flex-wrap: wrap;
  padding-top: 7px;
  padding-bottom: 7px;
  z-index: 20;
  box-shadow: 0 2px 14px rgba(15, 23, 42, 0.25);
}
.brand { display: flex; align-items: center; gap: 10px; flex: none; }
.brand-mark {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.12);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.brand-text h1 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: 0.5px; color: #f8fafc; }
.brand-text small { font-size: 11px; color: #94a3b8; }
.scene-switch {
  display: flex;
  gap: 4px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 10px;
  padding: 3px;
  flex: 1;
  min-width: 300px;
  justify-content: center;
}
.scene-btn {
  border: none;
  background: transparent;
  color: #cbd5e1;
  font-size: 12.5px;
  font-weight: 600;
  padding: 7px 14px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s;
}
.scene-btn:hover { color: #fff; background: rgba(255, 255, 255, 0.08); }
.scene-btn.active {
  background: #2563eb;
  color: #fff;
  box-shadow: 0 3px 10px rgba(37, 99, 235, 0.45);
}
.top-actions { display: flex; align-items: center; gap: 8px; flex: none; flex-wrap: wrap; }
.history-group { display: flex; gap: 4px; }
.top-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: #e2e8f0;
  font-size: 12.5px;
  padding: 7px 11px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.15s;
}
.top-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.14); }
.top-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.btn-ico { font-size: 15px; line-height: 1; }
.toggle-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  user-select: none;
  font-size: 12.5px;
  color: #cbd5e1;
}
.toggle-pill input { position: absolute; opacity: 0; width: 0; height: 0; }
.pill-track {
  width: 32px;
  height: 18px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.18);
  position: relative;
  transition: background 0.18s;
  flex: none;
}
.pill-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #e2e8f0;
  transition: transform 0.18s, background 0.18s;
}
.toggle-pill.on .pill-track { background: #2563eb; }
.toggle-pill.on .pill-knob { transform: translateX(14px); background: #fff; }
.export-top-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: linear-gradient(180deg, #22c55e, #16a34a);
  color: #fff;
  font-size: 13px;
  font-weight: 700;
  padding: 8px 15px;
  border-radius: 9px;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(22, 163, 74, 0.4);
  transition: filter 0.15s, transform 0.1s;
}
.export-top-btn:hover { filter: brightness(1.07); }
.export-top-btn:active { transform: translateY(1px); }

.workspace {
  flex: 1;
  display: flex;
  min-height: 0;
}
.canvas-area {
  flex: 1;
  min-width: 0;
  position: relative;
}
.side-panel {
  width: 402px;
  flex: none;
  background: #f1f5f9;
  border-left: 1px solid #d8dee9;
  min-height: 0;
}
.side-scroll {
  height: 100%;
  overflow-y: auto;
  padding: 14px 14px 24px;
}
.side-foot {
  margin: 6px 4px 0;
  font-size: 11.5px;
  color: #94a3b8;
  line-height: 1.7;
}
.toast {
  position: fixed;
  left: 50%;
  top: 76px;
  transform: translateX(-50%);
  background: rgba(15, 23, 42, 0.92);
  color: #f8fafc;
  font-size: 13px;
  padding: 10px 20px;
  border-radius: 999px;
  z-index: 200;
  box-shadow: 0 10px 30px rgba(15, 23, 42, 0.35);
  max-width: min(90vw, 640px);
  text-align: center;
}
.toast-fade-enter-active, .toast-fade-leave-active { transition: opacity 0.25s, transform 0.25s; }
.toast-fade-enter-from, .toast-fade-leave-to { opacity: 0; transform: translateX(-50%) translateY(-10px); }

@media (max-width: 1180px) {
  .brand-text small { display: none; }
  .scene-switch { min-width: 240px; }
  .side-panel { width: 360px; }
}
@media (max-width: 960px) {
  .app-shell { height: auto; min-height: 100dvh; overflow: visible; }
  .workspace { flex-direction: column; }
  .canvas-area { height: 62vh; min-height: 460px; }
  .side-panel { width: 100%; border-left: none; border-top: 1px solid #d8dee9; }
  .side-scroll { overflow: visible; }
  .topbar { gap: 8px; }
}
</style>
