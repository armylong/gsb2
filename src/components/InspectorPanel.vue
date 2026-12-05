<script setup lang="ts">
import { computed } from 'vue';
import type { Direction } from '../types';
import { activeBoard, applyEdit, deleteSelected, selectedItems, selection, groupSelected, ungroupSelected, setSelection } from '../store';
import { DIRECTION_LABEL } from '../core/geometry';
import { boardById } from '../store';

const items = computed(() => selectedItems());
const single = computed(() => (items.value.length === 1 ? items.value[0] : null));
const board = computed(() => boardById(selection.boardId) ?? activeBoard.value);
const hasSelection = computed(() => items.value.length > 0);
const groupCount = computed(() => new Set(items.value.map((i) => i.groupId).filter(Boolean)).size);

function setField(key: string, value: unknown): void {
  if (!single.value) return;
  applyEdit(board.value.id, single.value.id, { [key]: value }, fieldLabel(key));
}

function fieldLabel(key: string): string {
  return (
    {
      text: '修改字块内容',
      fontSize: '修改字号',
      color: '修改颜色',
      direction: '修改箭头方向',
      note: '修改备注',
      w: '修改宽度',
      h: '修改高度',
      rotation: '修改角度',
    }[key] ?? '修改属性'
  );
}

const directions: { value: Direction; label: string }[] = [
  { value: 'left', label: '←' },
  { value: 'up', label: '↑' },
  { value: 'right', label: '→' },
  { value: 'down', label: '↓' },
];

const palette = ['#1f3b57', '#a05a2c', '#2f6b8f', '#7a5230', '#556b2f', '#8a1f2b'];
</script>

<template>
  <aside class="inspector">
    <h3>选中对象</h3>
    <div v-if="!hasSelection" class="empty">
      <p>在展墙上点选字块或箭头；按住 <kbd>Shift</kbd> 加选，拖出框选。</p>
      <p>成组的字块会自动整体选中；按 <kbd>Alt</kbd> 点击可单独选中组内一件。</p>
      <p class="muted">当前板：{{ board?.name }}</p>
    </div>
    <template v-else>
      <div class="sel-head">
        <span class="count">{{ items.length }} 件</span>
        <span v-if="groupCount && !selection.drill" class="group-badge">{{ groupCount }} 个组 · 整组选中</span>
        <span v-if="selection.drill" class="drill-badge">组内单件</span>
      </div>
      <div v-if="single" class="fields">
        <label v-if="single.kind === 'text'">
          <span>文字</span>
          <input :value="single.text" maxlength="8" @change="setField('text', ($event.target as HTMLInputElement).value)" />
        </label>
        <label>
          <span>字号 mm</span>
          <input
            type="number"
            :value="single.fontSize"
            min="20"
            max="900"
            @change="setField('fontSize', Number(($event.target as HTMLInputElement).value))"
          />
        </label>
        <label>
          <span>宽 mm</span>
          <input
            type="number"
            :value="single.w"
            min="20"
            @change="setField('w', Number(($event.target as HTMLInputElement).value))"
          />
        </label>
        <label>
          <span>高 mm</span>
          <input
            type="number"
            :value="single.h"
            min="20"
            @change="setField('h', Number(($event.target as HTMLInputElement).value))"
          />
        </label>
        <label>
          <span>角度°</span>
          <input
            type="number"
            :value="single.rotation"
            step="0.5"
            @change="setField('rotation', Number(($event.target as HTMLInputElement).value))"
          />
        </label>
        <div v-if="single.kind === 'arrow'" class="dir-row">
          <span>朝向</span>
          <button
            v-for="d in directions"
            :key="d.value"
            class="dir"
            :class="{ on: single.direction === d.value }"
            :title="DIRECTION_LABEL[d.value]"
            @click="setField('direction', d.value)"
          >
            {{ d.label }}
          </button>
        </div>
        <div class="color-row">
          <span>颜色</span>
          <button
            v-for="c in palette"
            :key="c"
            class="swatch"
            :style="{ background: c }"
            :class="{ on: single.color === c }"
            @click="setField('color', c)"
          />
        </div>
        <label>
          <span>备注</span>
          <input :value="single.note ?? ''" placeholder="排板提醒" @change="setField('note', ($event.target as HTMLInputElement).value)" />
        </label>
        <div class="pos">中心：{{ Math.round(single.x) }} , {{ Math.round(single.y) }} mm</div>
      </div>
      <div v-else class="multi-note">
        多选时可整体移动、旋转、对齐或调整叠放次序。属性编辑需单选一件。
      </div>
      <div v-if="selection.drill" class="drill-note">
        当前只选中组内这一件；点击所在字组其他件或按 Esc 可回到整组。
      </div>
      <div class="row-btns">
        <button v-if="selection.drill" @click="setSelection(board.id, selection.ids, false)">回到整组</button>
        <button @click="groupSelected" :disabled="items.length < 2">编组</button>
        <button @click="ungroupSelected" :disabled="!groupCount">解散组</button>
        <button class="danger" @click="deleteSelected">删除</button>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.inspector {
  background: #fff;
  border: 1px solid #e3e8ee;
  border-radius: 12px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
h3 {
  margin: 0;
  font-size: 14px;
  color: #25313d;
}
.empty {
  font-size: 12.5px;
  color: #68727d;
  line-height: 1.7;
}
.empty p {
  margin: 0 0 4px;
}
.muted {
  color: #9aa3ad;
}
kbd {
  border: 1px solid #ccd4dc;
  border-bottom-width: 2px;
  border-radius: 4px;
  padding: 0 4px;
  font-size: 11px;
  background: #f8fafc;
}
.sel-head {
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: 12px;
}
.count {
  background: #1f6feb;
  color: #fff;
  border-radius: 999px;
  padding: 2px 9px;
}
.group-badge {
  background: #faf3e3;
  color: #8a6a2f;
  border-radius: 999px;
  padding: 2px 9px;
  border: 1px solid #e9d6ac;
}
.drill-badge {
  background: #eef4fd;
  color: #1f4e79;
  border-radius: 999px;
  padding: 2px 9px;
  border: 1px solid #cfe0fa;
}
.drill-note {
  font-size: 11.5px;
  color: #5b6570;
  background: #f7f9fb;
  border-radius: 7px;
  padding: 6px 8px;
}
.fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.fields label {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11.5px;
  color: #5b6570;
}
.fields label:first-child,
.color-row,
.dir-row,
.pos,
.multi-note {
  grid-column: 1 / -1;
}
input {
  border: 1px solid #d5dbe1;
  border-radius: 6px;
  padding: 5px 7px;
  font-size: 12.5px;
  width: 100%;
  box-sizing: border-box;
}
.dir-row,
.color-row {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: #5b6570;
}
.dir {
  width: 28px;
  height: 24px;
  border-radius: 5px;
  border: 1px solid #d5dbe1;
  background: #fff;
  cursor: pointer;
}
.dir.on {
  background: #1f6feb;
  color: #fff;
  border-color: #1f6feb;
}
.swatch {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid transparent;
  cursor: pointer;
}
.swatch.on {
  border-color: #fff;
  box-shadow: 0 0 0 2px #1f6feb;
}
.pos {
  font-size: 11.5px;
  color: #8792a0;
  font-variant-numeric: tabular-nums;
}
.multi-note {
  font-size: 12px;
  color: #68727d;
  background: #f7f9fb;
  border-radius: 8px;
  padding: 8px 10px;
}
.row-btns {
  display: flex;
  gap: 6px;
}
.row-btns button {
  flex: 1;
  border: 1px solid #d5dbe1;
  background: #fff;
  border-radius: 7px;
  padding: 6px 0;
  font-size: 12.5px;
  cursor: pointer;
}
.row-btns button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.row-btns .danger {
  border-color: #e9b4b4;
  color: #b91c1c;
}
</style>
