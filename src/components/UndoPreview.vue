<script setup lang="ts">
import { computed } from 'vue';
import { boardById, cancelUndo, confirmUndo, pendingUndo } from '../store';

const plan = computed(() => pendingUndo.value?.plan ?? null);
const target = computed(() => plan.value?.target ?? null);

const boardsTouched = computed(() => {
  if (!plan.value) return [];
  return [...new Set(plan.value.ops.flatMap((o) => o.boardIds))].map((id) => ({
    id,
    name: boardById(id)?.name ?? id,
    ops: plan.value!.ops.filter((o) => o.boardIds.includes(id)),
  }));
});

const scopeBoardName = computed(() =>
  plan.value ? (boardById(plan.value.scopeBoardId)?.name ?? plan.value.scopeBoardId) : '',
);

const crossOther = computed(() => {
  if (!plan.value) return [];
  const scope = plan.value.scopeBoardId;
  return plan.value.ops.filter(
    (o) => o.spansBoards || o.boardIds.some((id) => id !== scope),
  );
});

const targetIsCross = computed(() => !!target.value?.spansBoards);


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

function opRole(opId: string): 'target' | 'timeline' | 'dep' {
  if (!plan.value) return 'dep';
  if (opId === plan.value.target?.id) return 'target';
  if (plan.value.timelineOps.some((o) => o.id === opId)) return 'timeline';
  return 'dep';
}

function roleLabel(opId: string): string {
  const role = opRole(opId);
  if (role === 'target') return '目标';
  if (role === 'timeline') return '时间线';
  return '连带';
}
</script>

<template>
  <div v-if="plan" class="overlay" @click.self="cancelUndo">
    <div class="dialog">
      <header>
        <h3>撤销影响范围</h3>
        <button class="icon" @click="cancelUndo">✕</button>
      </header>

      <div class="scope-summary" :class="{ cross: targetIsCross || plan.crossBoardOps.length }">
        <div class="headline">
          <span class="pill" :class="{ cross: targetIsCross }">
            {{ targetIsCross ? '跨板操作' : '单板操作' }}
          </span>
          <strong>{{ target?.label }}</strong>
        </div>
        <p v-if="target?.crossNote" class="note">{{ target.crossNote }}</p>
        <p class="line">
          回到「<b>{{ scopeBoardName }}</b>」执行这条操作之前，共退回
          <b>{{ plan.ops.length }}</b> 条操作，涉及 <b>{{ boardsTouched.length }}</b> 块展墙：
          <span v-for="b in boardsTouched" :key="b.id" class="board-chip">{{ b.name }}（{{ b.ops.length }} 条）</span>
        </p>
        <p v-if="plan.timelineOps.length" class="warn">
          其中 {{ plan.timelineOps.length }} 条是本板上更晚的修改，会按时间线一并退回。
        </p>
        <p v-if="plan.dependentOps.length" class="warn">
          另有 {{ plan.dependentOps.length }} 条操作（含其他板上的修改）因改动了同一批字块/字组而被连带退回。
        </p>
      </div>

      <div v-if="crossOther.length" class="cross-box">
        <h4>会被一起退回的其他板 / 跨板操作</h4>
        <ul>
          <li v-for="op in crossOther" :key="op.id">
            <span class="op-kind">{{ kindIcon(op.kind) }}</span>
            <span class="op-label">{{ op.label }}</span>
            <span class="op-boards">
              <span v-for="bid in op.boardIds" :key="bid" class="mini-chip">{{ boardById(bid)?.name ?? bid }}</span>
            </span>
            <span class="tag" :class="opRole(op.id)">{{ op.spansBoards && opRole(op.id) !== 'target' ? '跨板·' : '' }}{{ roleLabel(op.id) }}</span>
          </li>
        </ul>
        <p class="hint">跨板操作在两块板上的改动会作为一次整体撤回，撤销后两块板会同时反映。</p>
      </div>

      <div class="ops">
        <h4>退回的操作（由新到旧执行）</h4>
        <ul>
          <li v-for="op in plan.ops" :key="op.id" :class="{ dep: opRole(op.id) !== 'target' }">
            <span class="op-kind">{{ kindIcon(op.kind) }}</span>
            <span class="op-label">{{ op.label }}</span>
            <span class="op-boards">
              <span v-for="bid in op.boardIds" :key="bid" class="mini-chip">{{ boardById(bid)?.name ?? bid }}</span>
            </span>
            <span class="tag" :class="opRole(op.id)">{{ roleLabel(op.id) }}</span>
          </li>
        </ul>
      </div>

      <footer>
        <span class="foot-note">撤销后这些操作会移出当前路线，可用“重做”恢复。</span>
        <div class="actions">
          <button class="ghost" @click="cancelUndo">再想想</button>
          <button class="danger" @click="confirmUndo">确认撤销 {{ plan.ops.length }} 条</button>
        </div>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(20, 28, 38, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: 24px;
}
.dialog {
  width: min(640px, 92vw);
  max-height: 86vh;
  overflow: auto;
  background: #fff;
  border-radius: 14px;
  box-shadow: 0 24px 80px rgba(15, 23, 42, 0.35);
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
header h3 {
  margin: 0;
  font-size: 17px;
}
.icon {
  border: none;
  background: transparent;
  font-size: 16px;
  cursor: pointer;
  color: #6b7280;
}
.scope-summary {
  border: 1px solid #d7e2ee;
  background: #f4f8fc;
  border-radius: 10px;
  padding: 12px 14px;
  font-size: 13px;
  line-height: 1.6;
}
.scope-summary.cross {
  border-color: #d6b37a;
  background: #fdf7ea;
}
.headline {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  flex-wrap: wrap;
}
.pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #dfeaf6;
  color: #1f4e79;
}
.pill.cross {
  background: #f0dcb4;
  color: #7a5a18;
}
.note {
  margin: 2px 0 6px;
  color: #7a6440;
  font-size: 12px;
}
.line {
  margin: 0;
}
.board-chip {
  display: inline-block;
  margin-right: 6px;
  background: #fff;
  border: 1px solid #cfd9e4;
  border-radius: 5px;
  padding: 0 6px;
  font-size: 12px;
}
.warn {
  margin: 6px 0 0;
  color: #92400e;
  font-size: 12px;
}
.cross-box {
  border: 1px dashed #d6b37a;
  border-radius: 10px;
  padding: 10px 14px;
  background: #fffdf7;
}
.cross-box h4,
.ops h4 {
  margin: 0 0 8px;
  font-size: 13px;
  color: #374151;
}
.cross-box ul,
.ops ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cross-box li,
.ops li {
  display: grid;
  grid-template-columns: 22px 1fr auto auto;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  padding: 5px 8px;
  border-radius: 6px;
  background: #f8fafc;
}
.ops li.dep {
  background: #fbf7ef;
}
.op-kind {
  display: inline-flex;
  width: 20px;
  height: 20px;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  background: #e8eef5;
  color: #33536e;
  font-size: 12px;
}
.op-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.op-boards {
  display: flex;
  gap: 3px;
}
.mini-chip {
  font-size: 10.5px;
  background: #eef2f7;
  border-radius: 4px;
  padding: 1px 5px;
  color: #4b5563;
}
.tag {
  font-size: 10.5px;
  border-radius: 4px;
  padding: 1px 6px;
  background: #1f6feb;
  color: #fff;
}
.tag.dep {
  background: #b08a3e;
}
.tag.timeline {
  background: #6b7280;
}
.hint {
  margin: 8px 0 0;
  font-size: 12px;
  color: #7a6440;
}
footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  border-top: 1px solid #edf1f5;
  padding-top: 12px;
}
.foot-note {
  font-size: 12px;
  color: #6b7280;
  max-width: 300px;
}
.actions {
  display: flex;
  gap: 8px;
}
button.ghost,
button.danger {
  border-radius: 8px;
  padding: 7px 14px;
  font-size: 13px;
  cursor: pointer;
}
button.ghost {
  border: 1px solid #d5dbe1;
  background: #fff;
}
button.danger {
  border: 1px solid #b91c1c;
  background: #b91c1c;
  color: #fff;
}
</style>
