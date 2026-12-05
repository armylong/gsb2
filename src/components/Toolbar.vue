<script setup lang="ts">
import type { AlignMode, OrderMode } from '../core/engine';
import {
  applyAlign,
  applyOrder,
  copyToOtherBoard,
  createArrow,
  createTextBlock,
  deleteSelected,
  groupSelected,
  moveToOtherBoard,
  selection,
  ungroupSelected,
  boards,
  requestUndo,
  redoNow,
  canRedo,
  engine,
} from '../store';

const alignButtons: { mode: AlignMode; label: string; title: string }[] = [
  { mode: 'left', label: '左', title: '左对齐（多选按选区，单选靠板左）' },
  { mode: 'hcenter', label: '中', title: '水平居中' },
  { mode: 'right', label: '右', title: '右对齐' },
  { mode: 'top', label: '上', title: '顶对齐' },
  { mode: 'vcenter', label: '↕', title: '垂直居中' },
  { mode: 'bottom', label: '下', title: '底对齐' },
];

const orderButtons: { mode: OrderMode; label: string; title: string }[] = [
  { mode: 'front', label: '顶', title: '置于最上层' },
  { mode: 'forward', label: '↑', title: '上移一层' },
  { mode: 'backward', label: '↓', title: '下移一层' },
  { mode: 'back', label: '底', title: '置于最下层' },
];

function otherBoardName(): string {
  const other = boards.value.find((b) => b.id !== selection.boardId);
  return other?.name ?? '另一块板';
}

function hasSelection(): boolean {
  return selection.ids.length > 0;
}
</script>

<template>
  <div class="toolbar">
    <div class="group">
      <label class="grp-label">放置</label>
      <button @click="createTextBlock()" title="在当前板中央放一个字块">＋ 文字块</button>
      <button @click="createArrow()" title="在当前板中央放一个方向箭头">＋ 箭头</button>
    </div>

    <div class="group">
      <label class="grp-label">对齐</label>
      <button
        v-for="b in alignButtons"
        :key="b.mode"
        class="sq"
        :title="b.title"
        :disabled="!hasSelection()"
        @click="applyAlign(b.mode)"
      >
        {{ b.label }}
      </button>
    </div>

    <div class="group">
      <label class="grp-label">叠放</label>
      <button
        v-for="b in orderButtons"
        :key="b.mode"
        class="sq"
        :title="b.title"
        :disabled="!hasSelection()"
        @click="applyOrder(b.mode)"
      >
        {{ b.label }}
      </button>
    </div>

    <div class="group">
      <label class="grp-label">跨板</label>
      <button
        :disabled="!hasSelection()"
        title="把选中字组复制到另一块板，副本可各自修改"
        @click="copyToOtherBoard()"
      >
        ⧉ 复制到{{ otherBoardName() }}
      </button>
      <button
        :disabled="!hasSelection()"
        title="把选中字组整组搬到另一块板，保留组内相对位置"
        @click="moveToOtherBoard()"
      >
        ⇄ 搬到{{ otherBoardName() }}
      </button>
    </div>

    <div class="group">
      <button :disabled="!hasSelection() || selection.ids.length < 2" @click="groupSelected">编组</button>
      <button :disabled="!hasSelection()" @click="ungroupSelected">解散组</button>
      <button :disabled="!hasSelection()" class="danger" @click="deleteSelected">删除</button>
    </div>

    <div class="group right">
      <button :disabled="!engine.ops.length" title="撤销当前板最近的操作（先显示影响范围）" @click="requestUndo()">
        ↶ 撤销
      </button>
      <button :disabled="!canRedo" title="重做上一次撤销" @click="redoNow">↷ 重做</button>
    </div>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  background: #fff;
  border: 1px solid #e3e8ee;
  border-radius: 12px;
  padding: 8px 12px;
}
.group {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-right: 10px;
  border-right: 1px solid #eef1f5;
}
.group:last-child {
  border-right: none;
}
.group.right {
  margin-left: auto;
}
.grp-label {
  font-size: 10.5px;
  color: #9aa3ad;
  margin-right: 2px;
}
button {
  border: 1px solid #d5dbe1;
  background: #fff;
  border-radius: 6px;
  padding: 5px 9px;
  font-size: 12px;
  cursor: pointer;
  color: #33414f;
}
button:hover:not(:disabled) {
  background: #f2f6fb;
  border-color: #bcd0e8;
}
button:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}
button.sq {
  width: 26px;
  padding: 5px 0;
  text-align: center;
}
button.danger {
  border-color: #e9b4b4;
  color: #b91c1c;
}
</style>
