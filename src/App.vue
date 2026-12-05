<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import BoardCanvas from './components/BoardCanvas.vue';
import Toolbar from './components/Toolbar.vue';
import InspectorPanel from './components/InspectorPanel.vue';
import HistoryPanel from './components/HistoryPanel.vue';
import UndoPreview from './components/UndoPreview.vue';
import {
  boards,
  cancelUndo,
  clearSelection,
  currentSelectionIds,
  deleteSelected,
  engine,
  loadScenario,
  notice,
  pendingUndo,
  redoNow,
  requestUndo,
  savedAt,
  scenarioId,
  selectBoard,
} from './store';
import { SCENARIOS } from './core/scenarios';
import type { Board } from './types';

const canvasRefs = ref<Record<string, InstanceType<typeof BoardCanvas> | null>>({});

function setCanvasRef(id: string, el: unknown): void {
  canvasRefs.value[id] = el as InstanceType<typeof BoardCanvas> | null;
}

const savedLabel = computed(() => {
  if (!savedAt.value) return '自动保存已开启';
  const s = Math.max(0, Math.round((Date.now() - savedAt.value) / 1000));
  return s < 2 ? '已保存' : `已保存 · ${s} 秒前`;
});

const showNotice = computed(() => notice.value !== null);

function pickScenario(id: string): void {
  if (id === scenarioId.value && confirm('重新载入会清空当前排法和历史，继续吗？')) {
    loadScenario(id);
    return;
  }
  if (confirm('载入内置排法会替换当前排法和历史记录，继续吗？')) loadScenario(id);
}

function onKey(e: KeyboardEvent): void {
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redoNow();
    else requestUndo();
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    redoNow();
  }
  if (e.key === 'Escape') {
    if (pendingUndo.value) cancelUndo();
    else clearSelection();
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && !e.metaKey && !e.ctrlKey) {
    if (currentSelectionIds().length) {
      e.preventDefault();
      deleteSelected();
    }
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

function fitBoard(id: string): void {
  canvasRefs.value[id]?.fitBoard();
}

function boardStatus(board: Board): string {
  const groupCount = new Set(board.items.map((i) => i.groupId).filter(Boolean)).size;
  return `${board.items.length} 件 · ${groupCount} 组`;
}
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <div class="logo">墙</div>
        <div>
          <h1>展墙泡沫字排板</h1>
          <p>同时排两块墙 · 清楚看到每次撤销影响哪块</p>
        </div>
      </div>
      <div class="scenario">
        <label>内置板面</label>
        <select :value="scenarioId" @change="pickScenario(($event.target as HTMLSelectElement).value)">
          <option v-for="s in SCENARIOS" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
        <span class="desc">{{ SCENARIOS.find((s) => s.id === scenarioId)?.description }}</span>
      </div>
      <div class="save-state" :title="'排法保存在本机浏览器中'">
        <span class="dot" />
        {{ savedLabel }}
      </div>
    </header>

    <div class="main">
      <div class="boards-column">
        <Toolbar />
        <div class="boards-grid">
          <section v-for="board in boards" :key="board.id" class="board-card" :class="{ active: board.id === engine.activeBoardId }">
            <div class="card-head" @click="selectBoard(board.id)">
              <div class="title-wrap">
                <span class="accent" :style="{ background: board.accent }" />
                <div>
                  <h2>{{ board.name }}</h2>
                  <p>{{ board.subtitle }}</p>
                </div>
              </div>
              <div class="meta">
                <span class="dims">{{ board.width }} × {{ board.height }} mm</span>
                <span class="counts">{{ boardStatus(board) }}</span>
                <button class="fit" @click.stop="fitBoard(board.id)">适配视图</button>
              </div>
            </div>
            <BoardCanvas
              :key="board.id"
              :board="board"
              :ref="(el) => setCanvasRef(board.id, el)"
            />
            <footer class="card-foot">
              <span class="note">{{ board.note }}</span>
              <span class="zoom">视图：{{ Math.round(board.view.scale * 1000) / 10 }}% · 各自保留</span>
            </footer>
          </section>
        </div>
      </div>

      <div class="side-column">
        <InspectorPanel />
        <HistoryPanel />
      </div>
    </div>

    <div v-if="showNotice" class="notice" :class="notice!.tone" @click="notice = null">
      {{ notice!.text }}
    </div>

    <UndoPreview v-if="pendingUndo" />
  </div>
</template>

<style scoped>
.app {
  min-height: 100vh;
  background: #f1f4f7;
  color: #25313d;
  font-family: 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif;
  display: flex;
  flex-direction: column;
}
.topbar {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 12px 20px;
  background: #fff;
  border-bottom: 1px solid #e3e8ee;
  flex-wrap: wrap;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.logo {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: #1f3b57;
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 19px;
  font-family: 'Songti SC', serif;
}
.brand h1 {
  margin: 0;
  font-size: 17px;
  letter-spacing: 0.02em;
}
.brand p {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: #8792a0;
}
.scenario {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: 12px;
}
.scenario label {
  font-size: 11.5px;
  color: #8792a0;
}
select {
  border: 1px solid #d5dbe1;
  border-radius: 7px;
  padding: 5px 8px;
  font-size: 12.5px;
  background: #fff;
}
.desc {
  font-size: 11.5px;
  color: #8792a0;
  max-width: 340px;
}
.save-state {
  margin-left: auto;
  font-size: 11.5px;
  color: #5b6570;
  display: flex;
  align-items: center;
  gap: 5px;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #2f7d4f;
}
.main {
  flex: 1;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 360px;
  gap: 14px;
  padding: 14px 20px 20px;
  min-height: 0;
}
.boards-column {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.boards-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
  min-height: 0;
}
.board-card {
  background: #fff;
  border: 1px solid #e3e8ee;
  border-radius: 12px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.board-card.active {
  border-color: #bcd0e8;
  box-shadow: 0 0 0 2px #1f6feb22;
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 14px;
  cursor: pointer;
  gap: 10px;
}
.title-wrap {
  display: flex;
  align-items: center;
  gap: 9px;
}
.accent {
  width: 4px;
  height: 30px;
  border-radius: 3px;
}
.card-head h2 {
  margin: 0;
  font-size: 15px;
}
.card-head p {
  margin: 1px 0 0;
  font-size: 11px;
  color: #8792a0;
}
.meta {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: #6b7280;
}
.dims,
.counts {
  font-variant-numeric: tabular-nums;
}
.fit {
  border: 1px solid #d5dbe1;
  background: #fff;
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 11px;
  cursor: pointer;
}
.board-card :deep(.canvas-root) {
  height: clamp(300px, 34vh, 520px);
}
.card-foot {
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  color: #9aa3ad;
  padding: 6px 14px;
  border-top: 1px solid #f1f4f7;
  gap: 10px;
}
.side-column {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  min-height: 0;
}
.side-column > *:last-child {
  flex: 1;
  min-height: 0;
}
.notice {
  position: fixed;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  background: #25313d;
  color: #fff;
  font-size: 12.5px;
  padding: 8px 16px;
  border-radius: 999px;
  box-shadow: 0 6px 24px rgba(15, 23, 42, 0.28);
  cursor: pointer;
  z-index: 900;
}
.notice.warn {
  background: #92400e;
}
@media (max-width: 1080px) {
  .main {
    grid-template-columns: 1fr;
  }
  .side-column {
    flex-direction: row;
    flex-wrap: wrap;
  }
  .side-column > * {
    flex: 1 1 340px;
  }
}
</style>
