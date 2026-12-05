<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Operation } from '../types';
import {
  activeBoard,
  activeTab,
  archiveCount,
  boardById,
  currentRouteId,
  engine,
  locateLastUndo,
  locateItem,
  pendingUndo,
  redoNow,
  requestUndo,
  routeList,
  undoLocatableTargets,
  visibleOps,
} from '../store';



const hoverOpId = ref<string | null>(null);

const applied = computed(() => [...visibleOps()].sort((a, b) => b.seq - a.seq));

const routes = computed(() => routeList());
const routeCount = computed(() => routes.value.length);
const locatable = computed(() => undoLocatableTargets());
const lastUndo = computed(() => engine.lastUndo);

function kindIcon(kind: string): string {
  return (
    {
      create: '＋',
      move: '↔',
      rotate: '⟳',
      resize: '⤢',
      align: '⇥',
      reorder: '☰',
      delete: '✕',
      'copy-group': '⧉',
      'move-group': '⇄',
      'edit-text': 'Aa',
      style: '◐',
      seed: '◇',
    }[kind] ?? '•'
  );
}

function boardNames(op: Operation): string {
  return op.boardIds.map((id) => boardById(id)?.name ?? id).join(' + ');
}

function firstAffected(op: Operation): { boardId: string; itemId: string } | null {
  for (const p of op.patches) {
    if (p.t === 'update') return { boardId: p.boardId, itemId: p.itemId };
    if (p.t === 'add' || p.t === 'remove') return { boardId: p.boardId, itemId: p.item.id };
  }
  return null;
}

function onOpClick(op: Operation): void {
  requestUndo(op.id);
}

function onOpLocate(e: MouseEvent, op: Operation): void {
  e.stopPropagation();
  const target = firstAffected(op);
  if (target) locateItem(target.boardId, target.itemId);
}

function opTone(op: Operation): string {
  if (op.id === pendingUndo.value?.plan.target?.id) return 'target';
  if (pendingUndo.value?.plan.ops.some((o) => o.id === op.id)) return 'pending';
  if (!op.boardIds.includes(engine.activeBoardId)) return 'other';
  return '';
}
</script>

<template>
  <aside class="panel">
    <header class="panel-head">
      <div class="tabs">
        <button :class="{ on: activeTab === 'history' }" @click="activeTab = 'history'">操作历史</button>
        <button :class="{ on: activeTab === 'routes' }" @click="activeTab = 'routes'">
          修改路线
          <span v-if="archiveCount" class="arch">{{ archiveCount }}</span>
        </button>
      </div>
      <div class="head-actions">
        <button class="small" :disabled="!engine.ops.length" title="撤销当前板最近的操作" @click="requestUndo()">
          撤销
        </button>
        <button class="small" :disabled="!engine.redoStack.length" title="重做" @click="redoNow">重做</button>
      </div>
    </header>

    <div v-if="activeTab === 'history'" class="body">
      <div class="scope-hint">
        <span class="board-dot" />
        <b>{{ activeBoard?.name }}</b> 为当前板；普通撤销只作用于当前板，跨板操作会整条退回。
        <span class="route-now">当前路线 {{ currentRouteId }} / 共 {{ routeCount }} 条</span>
      </div>

      <div v-if="lastUndo" class="locate-banner">
        <div>
          <strong>刚刚撤销：{{ lastUndo.label }}</strong>
          <div class="sub">
            影响 {{ lastUndo.boardIds.map((id) => boardById(id)?.name ?? id).join(' + ') }}
            <span v-if="lastUndo.changes.some((c) => c.itemIds.length)"> · {{ lastUndo.changes.reduce((n, c) => n + c.itemIds.length, 0) }} 件对象</span>
          </div>
        </div>
        <div class="locate-actions">
          <button
            v-for="t in locatable"
            :key="t.boardId"
            class="locate"
            :title="`切到${boardById(t.boardId)?.name}，把撤销涉及的对象移回可见范围并高亮`"
            @click="locateLastUndo(t)"
          >
            找回 · {{ boardById(t.boardId)?.name }}
          </button>
        </div>
      </div>

      <div v-if="!applied.length" class="empty">还没有操作记录。修改会自动保存，并记在本板上。</div>

      <ul class="op-list">
        <li
          v-for="op in applied"
          :key="op.id"
          :class="['op-row', opTone(op)]"
          @mouseenter="hoverOpId = op.id"
          @mouseleave="hoverOpId = null"
        >
          <div class="row-main" @click="onOpClick(op)">
            <span class="icon">{{ kindIcon(op.kind) }}</span>
            <span class="label">{{ op.label }}</span>
            <span class="boards" :class="{ cross: op.spansBoards }">
              {{ op.spansBoards ? '跨板 · ' : '' }}{{ boardNames(op) }}
            </span>
            <span class="route-chip" :class="{ current: op.routeId === currentRouteId }" :title="op.branchStart ? '这条修改路线的起点' : '所属修改路线'">
              {{ op.branchStart ? '新路线 ' : '路线 ' }}{{ op.routeId }}
            </span>
            <span class="seq">#{{ op.seq }}</span>
          </div>
          <div class="row-side">
            <button class="link" title="定位到该操作涉及的对象" @click="onOpLocate($event, op)">定位</button>
            <button class="undo-btn" title="撤销到这条操作之前（会先显示影响范围）" @click.stop="onOpClick(op)">
              撤到此前
            </button>
          </div>
          <div v-if="op.seq === engine.ops[engine.ops.length - 1]?.seq" class="newest">最新</div>
        </li>
      </ul>

      <div class="legend">
        <span class="legend-item other">灰底 = 另一块板上的操作（普通撤销不会动它）</span>
        <span class="legend-item cross">跨板标记 = 一次整体撤回，两块板同时反映</span>
      </div>
      <p class="tip">
        提示：点击任意一条历史，会先弹出「撤销影响范围」，列清哪些跨板操作、哪些连带修改会一起退回，确认后才执行。
      </p>
    </div>

    <div v-else class="body">
      <div class="scope-hint routes">
        每条“修改路线”是撤销后重新开始的一段历史。路线标有起点，便于分清当前保存的排法属于哪条线。
      </div>
      <ul class="route-list">
        <li v-for="r in routes" :key="r.routeId" :class="{ current: r.current }">
          <div class="route-head">
            <span class="route-id">路线 {{ r.routeId }}</span>
            <span v-if="r.current" class="now">当前路线</span>
            <span v-if="r.ops.some((o) => o.branchStart)" class="branch">分叉点</span>
            <span class="route-count">{{ r.ops.length }} 条已生效</span>
          </div>
          <ul class="mini-ops">
            <li v-for="op in [...r.ops].sort((a, b) => b.seq - a.seq)" :key="op.id">
              <span class="dot" />
              <span class="mini-label">{{ op.label }}</span>
              <span class="mini-boards">{{ boardNames(op) }}</span>
            </li>
            <li v-for="op in [...r.archivedOps].sort((a, b) => b.seq - a.seq)" :key="op.id" class="retired-row">
              <span class="dot off" />
              <span class="mini-label">{{ op.label }}</span>
              <span class="mini-boards">{{ boardNames(op) }}</span>
              <span class="retired-tag">已退回</span>
            </li>
            <li v-if="!r.ops.length && !r.archivedOps.length" class="retired">这个路线还没有操作</li>
          </ul>
        </li>
      </ul>
      <div class="archive">
        <h4>已退回的操作（可重做）</h4>
        <ul v-if="engine.archive.length">
          <li v-for="op in [...engine.archive].sort((a, b) => b.seq - a.seq).slice(0, 8)" :key="op.id">
            <span class="arch-icon">{{ kindIcon(op.kind) }}</span>
            <span>{{ op.label }}</span>
            <span class="mini-boards">{{ boardNames(op) }}</span>
          </li>
        </ul>
        <p v-else class="muted">暂无；撤销后这里会出现记录。</p>
        <p v-if="currentRouteId > 1" class="muted">
          当前在第 {{ currentRouteId }} 条路线；之前路线上的操作已归档，用“重做”可回到当时的排法。
        </p>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.panel {
  background: #fff;
  border: 1px solid #e3e8ee;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-height: 0;
}
.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid #edf1f5;
  padding: 8px 10px;
  gap: 8px;
}
.tabs {
  display: flex;
  gap: 4px;
}
.tabs button {
  border: 1px solid transparent;
  background: transparent;
  border-radius: 6px;
  font-size: 12.5px;
  padding: 5px 9px;
  cursor: pointer;
  color: #5b6570;
}
.tabs button.on {
  background: #eef4fd;
  border-color: #cfe0fa;
  color: #1f4e79;
  font-weight: 600;
}
.arch {
  display: inline-block;
  margin-left: 4px;
  font-size: 10px;
  background: #ede2c9;
  color: #7a5a18;
  border-radius: 999px;
  padding: 0 5px;
}
.head-actions {
  display: flex;
  gap: 4px;
}
.small {
  font-size: 11.5px;
  border: 1px solid #d5dbe1;
  background: #fff;
  border-radius: 6px;
  padding: 4px 8px;
  cursor: pointer;
}
.small:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.body {
  padding: 10px 12px 12px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.scope-hint {
  font-size: 11.5px;
  color: #5b6570;
  background: #f6f9fc;
  border: 1px solid #e2ebf4;
  border-radius: 8px;
  padding: 7px 9px;
  line-height: 1.55;
}
.scope-hint.routes {
  background: #fbf8f1;
  border-color: #eee1c6;
}
.board-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #1f6feb;
  margin-right: 5px;
  vertical-align: 1px;
}
.locate-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: #f0f7f1;
  border: 1px solid #cfe6d3;
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12px;
}
.locate-banner .sub {
  color: #5b6570;
  font-size: 11px;
  margin-top: 2px;
}
.locate-actions {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.locate {
  border: 1px solid #2f7d4f;
  background: #2f7d4f;
  color: #fff;
  border-radius: 6px;
  padding: 5px 10px;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.op-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.op-row {
  border: 1px solid #eef2f6;
  border-radius: 8px;
  background: #fcfdff;
  padding: 4px 8px;
  position: relative;
}
.op-row.other {
  opacity: 0.66;
  background: #f7f8f9;
}
.op-row.target {
  border-color: #1f6feb;
  box-shadow: 0 0 0 1px #1f6feb inset;
}
.op-row.pending {
  border-color: #b08a3e;
  background: #fffcf3;
}
.row-main {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  cursor: pointer;
  padding-right: 84px;
}
.row-side {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  gap: 4px;
  opacity: 0;
  transition: opacity 0.12s;
}
.op-row:hover .row-side {
  opacity: 1;
}
.icon {
  width: 19px;
  height: 19px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #e8eef5;
  border-radius: 5px;
  color: #33536e;
  font-size: 11px;
  flex: none;
}
.label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.boards {
  font-size: 10.5px;
  color: #6b7280;
  background: #f1f4f8;
  border-radius: 4px;
  padding: 1px 5px;
  flex: none;
}
.boards.cross {
  background: #f5e7c8;
  color: #7a5a18;
  font-weight: 600;
}
.route-chip {
  font-size: 9.5px;
  color: #7a8490;
  border: 1px solid #e4e9ef;
  border-radius: 4px;
  padding: 0 4px;
  flex: none;
}
.route-chip.current {
  color: #1f4e79;
  border-color: #cfe0fa;
  background: #f2f7fe;
}
.route-now {
  display: inline-block;
  margin-left: 6px;
  font-size: 10.5px;
  color: #1f4e79;
  background: #eaf2fd;
  border-radius: 4px;
  padding: 0 5px;
}
.seq {
  font-size: 10px;
  color: #9aa3ad;
  flex: none;
}
.link,
.undo-btn {
  border: 1px solid #d5dbe1;
  background: #fff;
  border-radius: 5px;
  font-size: 10.5px;
  padding: 2px 6px;
  cursor: pointer;
}
.undo-btn {
  border-color: #c6d6ea;
  color: #1f4e79;
}
.newest {
  position: absolute;
  left: -3px;
  top: -3px;
  font-size: 9px;
  background: #1f6feb;
  color: #fff;
  border-radius: 4px;
  padding: 0 4px;
}
.legend {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 10.5px;
  color: #8792a0;
}
.legend-item {
  padding-left: 10px;
  position: relative;
}
.legend-item::before {
  content: '';
  position: absolute;
  left: 0;
  top: 5px;
  width: 6px;
  height: 6px;
  border-radius: 2px;
}
.legend-item.other::before {
  background: #cbd3da;
}
.legend-item.cross::before {
  background: #d6b37a;
}
.tip {
  font-size: 11px;
  color: #8792a0;
  margin: 0;
  line-height: 1.5;
}
.empty {
  font-size: 12px;
  color: #8792a0;
  padding: 10px 4px;
}
.route-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.route-list > li {
  border: 1px solid #eef2f6;
  border-radius: 9px;
  padding: 8px 10px;
}
.route-list > li.current {
  border-color: #cfe0fa;
  background: #f7faff;
}
.route-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  margin-bottom: 5px;
}
.route-id {
  font-weight: 600;
  color: #25313d;
}
.now {
  font-size: 10px;
  background: #1f6feb;
  color: #fff;
  border-radius: 999px;
  padding: 1px 7px;
}
.branch {
  font-size: 10px;
  background: #f5e7c8;
  color: #7a5a18;
  border-radius: 999px;
  padding: 1px 7px;
}
.route-count {
  margin-left: auto;
  font-size: 10.5px;
  color: #9aa3ad;
}
.mini-ops {
  list-style: none;
  margin: 0;
  padding: 0 0 0 2px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.mini-ops li {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: #4b5563;
}
.dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #b7c1cb;
  flex: none;
}
.mini-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mini-boards {
  font-size: 10px;
  color: #9aa3ad;
  background: #f1f4f8;
  border-radius: 4px;
  padding: 0 4px;
}
.retired {
  color: #b08a3e;
  font-style: italic;
}
.retired-row {
  opacity: 0.72;
}
.dot.off {
  background: #d3c3a1;
}
.retired-tag {
  font-size: 9.5px;
  color: #8a6a2f;
  background: #f6ecd8;
  border-radius: 4px;
  padding: 0 4px;
}
.archive {
  border-top: 1px dashed #e3e8ee;
  padding-top: 8px;
}
.archive h4 {
  margin: 0 0 6px;
  font-size: 12px;
  color: #374151;
}
.archive ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.archive li {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: #7a8490;
}
.arch-icon {
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #f0f2f4;
  border-radius: 4px;
  font-size: 10px;
  flex: none;
}
.muted {
  font-size: 11px;
  color: #9aa3ad;
  margin: 6px 0 0;
}
</style>
