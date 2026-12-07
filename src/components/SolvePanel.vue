<script setup lang="ts">
// 可行性检查面板：无解（带可定位证据）/ 唯一 / 至少两种；多解时 A/B 切换与差异位置
import { computed } from 'vue'
import { actions, state } from '../state/store'
import { VIEW_SPECS } from '../domain/views'
import type { ConflictEvidence } from '../domain/solver'
import type { ViewCellRef } from '../domain/types'

const report = computed(() => state.solve)

function cellShort(ref: ViewCellRef): string {
  return `${VIEW_SPECS[ref.view].short}图 ${ref.r + 1}-${ref.c + 1}`
}
function cellFull(ref: ViewCellRef): string {
  const s = VIEW_SPECS[ref.view]
  return `${s.name} · ${s.rowLabels[ref.r]} · ${s.colLabels[ref.c]}`
}
function evidenceKindLabel(e: ConflictEvidence): string {
  switch (e.kind) {
    case 'gravity-front':
    case 'gravity-side':
      return '层间矛盾'
    case 'cross-bottom':
      return '跨图冲突'
    case 'footprint-line':
      return '投影线空缺'
    case 'coverage-empty':
      return '无法覆盖'
    default:
      return '冲突核'
  }
}

const pairA = computed(() => report.value?.pair?.a ?? 0)
const pairB = computed(() => report.value?.pair?.b ?? 1)
const viewingIdx = computed(() => state.solutionIdx)

function showPair(which: 'a' | 'b'): void {
  const idx = which === 'a' ? pairA.value : pairB.value
  actions.viewSolution(viewingIdx.value === idx ? null : idx)
}
function loadViewingToTrial(): void {
  if (viewingIdx.value !== null) actions.loadSolutionToTrial(viewingIdx.value)
}
</script>

<template>
  <section class="card solve-card" :class="{ checking: state.solving }">
    <header class="sl-head">
      <div>
        <h2>三张目标影子 · 可行性检查</h2>
        <p class="sl-sub">只在 4×4 台、每格 0–4 块的小尺寸内做约束求解与枚举</p>
      </div>
      <button type="button" class="btn btn-primary" :disabled="state.solving" @click="actions.checkNow()">
        <span v-if="state.solving" class="spin"></span>
        {{ state.solving ? '正在检查…' : '检查可行性' }}
      </button>
    </header>

    <div v-if="state.solving && !report" class="sl-loading">
      <span class="spin spin-lg"></span>
      <p>正在把三张影子编译成约束并搜索摆法…</p>
    </div>

    <template v-else-if="report">
      <div v-if="state.solving" class="sl-stale">目标刚被修改，正在按最新目标重新判定，下方为上一次结果…</div>

      <!-- 无解 -->
      <div v-if="report.verdict === 'unsat'" class="verdict verdict-unsat">
        <div class="verdict-banner">
          <span class="verdict-icon">⚠</span>
          <div>
            <h3>无解：这三张完整目标影子不存在任何摆法</h3>
            <p>求解器枚举/传播后确认 0 个可行高度台；下面是能定位到具体图格的冲突证据，红色圈也标在对应图上。</p>
          </div>
        </div>
        <div class="evidence-list">
          <article v-for="(e, i) in report.evidence" :key="e.id" class="evidence-item">
            <div class="ev-head">
              <span class="ev-index">{{ i + 1 }}</span>
              <span class="ev-kind">{{ evidenceKindLabel(e) }}</span>
              <h4>{{ e.title }}</h4>
            </div>
            <p class="ev-detail">{{ e.detail }}</p>
            <div class="ev-cells">
              <button
                v-for="(cell, ci) in e.cells"
                :key="ci"
                type="button"
                class="cell-chip"
                :title="cellFull(cell)"
                @click="actions.locateEvidenceCell(cell)"
              >
                🎯 {{ cellShort(cell) }}
              </button>
            </div>
          </article>
        </div>
      </div>

      <!-- 唯一 -->
      <div v-else-if="report.verdict === 'unique'" class="verdict verdict-unique">
        <div class="verdict-banner">
          <span class="verdict-icon">✓</span>
          <div>
            <h3>唯一：只有一种积木台能同时满足三张影子</h3>
            <p>所有台位高度都被顶视占用与各视图空层上限锁死。可以在立体预览中查看这唯一摆法，三张图会逐格全绿。</p>
          </div>
        </div>
        <div class="sl-actions-row">
          <button type="button" class="btn btn-primary" @click="actions.viewSolution(0)">
            {{ viewingIdx === 0 ? '返回我的试摆' : '在立体预览中查看唯一摆法' }}
          </button>
          <button type="button" class="btn btn-soft" @click="actions.loadSolutionToTrial(0)">把唯一摆法载入我的台面</button>
        </div>
      </div>

      <!-- 多解 -->
      <div v-else class="verdict verdict-multi">
        <div class="verdict-banner">
          <span class="verdict-icon">◇</span>
          <div>
            <h3>至少两种：找到 {{ report.solutions.length }} 种可行摆法{{ report.exhausted ? '（已枚举全部）' : '（解较多，列出前 ' + report.solutions.length + ' 种）' }}</h3>
            <p>挑出了差异最大的两种方案供课堂对比：切换时立体预览、台面编辑器与三张影子始终对应目标逐格一致。</p>
          </div>
        </div>

        <div v-if="report.pair" class="pair-switch">
          <div class="pair-buttons">
            <button
              type="button"
              class="pair-btn pair-a"
              :class="{ active: viewingIdx === pairA }"
              @click="showPair('a')"
            >
              <span class="pair-tag">A</span>
              <span class="pair-name">方案一</span>
            </button>
            <button
              type="button"
              class="pair-btn pair-b"
              :class="{ active: viewingIdx === pairB }"
              @click="showPair('b')"
            >
              <span class="pair-tag">B</span>
              <span class="pair-name">方案二</span>
            </button>
          </div>
          <div class="pair-diff-info">
            <p>
              A、B 在 <strong>{{ report.diffTiles.length }}</strong> 个台面格上高度不同
              <span class="diff-legend"><i></i>品红菱形 / 紫框</span>
            </p>
            <div class="diff-chips">
              <span v-for="t in report.diffTiles" :key="`${t.x}-${t.z}`" class="diff-chip" :title="`世界坐标 x=${t.x}（左→右）, z=${t.z}（后→前）`">
                x={{ t.x }}, z={{ t.z }}
              </span>
            </div>
          </div>
        </div>

        <div class="sl-actions-row">
          <button type="button" class="btn btn-ghost" :disabled="viewingIdx === null" @click="actions.viewSolution(null)">← 返回我的试摆</button>
          <button
            type="button"
            class="btn btn-soft"
            :disabled="viewingIdx === null"
            @click="loadViewingToTrial"
          >
            把当前查看的方案载入我的台面
          </button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.solve-card {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.sl-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}
.sl-head h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 800;
  color: #0f172a;
}
.sl-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: #94a3b8;
}
.sl-loading {
  display: flex;
  align-items: center;
  gap: 12px;
  color: #64748b;
  font-size: 13px;
  padding: 18px 4px;
}
.spin {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(255, 255, 255, 0.5);
  border-top-color: #fff;
  border-radius: 50%;
  display: inline-block;
  animation: spin 0.8s linear infinite;
  vertical-align: -2px;
  margin-right: 6px;
}
.spin-lg {
  width: 26px;
  height: 26px;
  border: 3px solid #c7d2fe;
  border-top-color: #4f46e5;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.sl-stale {
  font-size: 12px;
  color: #b45309;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 8px;
  padding: 7px 10px;
}
.verdict-banner {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  border-radius: 12px;
  padding: 14px;
}
.verdict-banner h3 {
  margin: 0 0 4px;
  font-size: 15.5px;
  font-weight: 800;
}
.verdict-banner p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
}
.verdict-unsat .verdict-banner {
  background: linear-gradient(135deg, #fef2f2, #fee2e2);
  border: 1px solid #fecaca;
  color: #991b1b;
}
.verdict-unique .verdict-banner {
  background: linear-gradient(135deg, #f0fdf4, #dcfce7);
  border: 1px solid #bbf7d0;
  color: #166534;
}
.verdict-multi .verdict-banner {
  background: linear-gradient(135deg, #fffbeb, #fef3c7);
  border: 1px solid #fde68a;
  color: #92400e;
}
.verdict-icon {
  flex: none;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 20px;
  font-weight: 900;
  color: #fff;
  background: currentColor;
  /* 用伪元素式反色：直接给图标圆底 */
}
.verdict-unsat .verdict-icon { background: #dc2626; }
.verdict-unique .verdict-icon { background: #16a34a; }
.verdict-multi .verdict-icon { background: #d97706; }

.evidence-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.evidence-item {
  border: 1px solid #fecaca;
  background: #fffafa;
  border-radius: 12px;
  padding: 12px 14px;
}
.ev-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ev-index {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #dc2626;
  color: #fff;
  font-size: 12px;
  font-weight: 800;
  display: grid;
  place-items: center;
  flex: none;
}
.ev-kind {
  font-size: 10.5px;
  font-weight: 800;
  color: #b91c1c;
  background: #fee2e2;
  border-radius: 999px;
  padding: 2px 8px;
}
.ev-head h4 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 800;
  color: #7f1d1d;
  flex-basis: 100%;
  line-height: 1.5;
}
.ev-detail {
  margin: 7px 0 9px;
  font-size: 12.5px;
  line-height: 1.7;
  color: #7f1d1d;
  opacity: 0.88;
}
.ev-cells {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.cell-chip {
  border: 1.5px solid #fca5a5;
  background: #fff;
  color: #b91c1c;
  border-radius: 999px;
  padding: 4px 11px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.12s ease;
}
.cell-chip:hover {
  background: #dc2626;
  color: #fff;
  border-color: #dc2626;
  transform: translateY(-1px);
}
.sl-actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.pair-switch {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 14px;
  align-items: center;
  border: 1px solid #fde68a;
  background: #fffdf5;
  border-radius: 12px;
  padding: 12px 14px;
}
.pair-buttons {
  display: flex;
  gap: 8px;
}
.pair-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  border: 2px solid #e2e8f0;
  background: #fff;
  border-radius: 12px;
  padding: 8px 16px;
  cursor: pointer;
  font-weight: 800;
  color: #475569;
  transition: all 0.14s ease;
}
.pair-tag {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: #fff;
  font-size: 16px;
  background: #94a3b8;
}
.pair-btn.pair-a.active {
  border-color: #4f46e5;
  box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.18);
  color: #4338ca;
}
.pair-a.active .pair-tag { background: #4f46e5; }
.pair-btn.pair-b.active {
  border-color: #c026d3;
  box-shadow: 0 0 0 3px rgba(192, 38, 211, 0.18);
  color: #a21caf;
}
.pair-b.active .pair-tag { background: #c026d3; }
.pair-btn:hover { transform: translateY(-1px); }
.pair-diff-info p {
  margin: 0 0 7px;
  font-size: 12.5px;
  color: #78350f;
  line-height: 1.6;
}
.diff-legend {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 8px;
  font-weight: 700;
}
.diff-legend i {
  width: 10px;
  height: 10px;
  background: #d946ef;
  border-radius: 2px;
  transform: rotate(45deg);
  display: inline-block;
}
.diff-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.diff-chip {
  font-size: 11.5px;
  font-weight: 700;
  color: #a21caf;
  background: #fdf4ff;
  border: 1px solid #f5d0fe;
  border-radius: 6px;
  padding: 2px 8px;
}
@media (max-width: 640px) {
  .pair-switch { grid-template-columns: 1fr; }
}
</style>
