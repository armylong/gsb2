<script setup lang="ts">
import { computed } from 'vue'
import { closePrint, state } from '../core/store'
import { markColor } from '../core/validation'
import { connectorShort, readOnceReason, todayLabel } from '../core/format'
import type { Expansion, Transition } from '../core/types'

// 应用启动即载入合法的练习一，展开始终存在；打印按钮只在有展开时使用。
const expansion = computed<Expansion>(() => state.expansion as Expansion)

const labelOf = computed(() => {
  const map = new Map(state.measures.map((m) => [m.id, m.label]))
  return (id?: string): string => (id ? map.get(id) ?? '?' : '—')
})

function colorOfEntry(t: Transition): string {
  return t.markId ? markColor(state.marks, t.markId) : '#8a8175'
}

function typeName(t: Transition): string {
  if (t.kind === 'repeat-jump') return '反复跳回'
  if (t.kind === 'volta-jump') return '第一房末跳回'
  if (t.kind === 'volta-skip') return '跳过第一房'
  return '顺读'
}

interface MeasureRow {
  id: string
  label: string
  positions: number[]
  once: boolean
  reason: string
}

const measureRows = computed<MeasureRow[]>(() => {
  if (!expansion.value) return []
  return state.measures.map((m) => {
    const positions = expansion.value!.positionsByMeasure[m.id] ?? []
    let reason = ''
    if (positions.length === 1) {
      const step = expansion.value!.steps[positions[0] - 1]
      reason = readOnceReason(step).text
    }
    return { id: m.id, label: m.label, positions, once: positions.length === 1, reason }
  })
})

const readOnceRows = computed(() => measureRows.value.filter((r) => r.once))

function doPrint(): void {
  window.print()
}
</script>

<template>
  <Teleport to="body">
    <div v-if="state.printOpen" class="print-root" role="dialog" aria-modal="true" aria-label="打印演奏顺序">
      <div class="print-toolbar">
        <div class="toolbar-title">
          <strong>打印预览</strong>
          <span>打印时只输出下方核对单，可直接选「另存为 PDF」</span>
        </div>
        <div class="toolbar-actions">
          <button type="button" class="btn btn-primary" @click="doPrint">🖨 打印 / 另存 PDF</button>
          <button type="button" class="btn btn-outline" @click="closePrint">关闭预览</button>
        </div>
      </div>

      <div class="print-sheet">
        <header class="sheet-header">
          <div class="sheet-title-block">
            <h1>读谱顺序核对单</h1>
            <p class="sheet-sub">乐团排练 · 反复记号演奏顺序</p>
          </div>
          <div class="sheet-meta">
            <p><b>练习：</b>{{ state.exerciseName }}</p>
            <p><b>日期：</b>{{ todayLabel() }}</p>
            <p class="fill-line">班级：__________　姓名：__________</p>
          </div>
        </header>

        <p v-if="state.configInvalid" class="sheet-stale-note">
          注：当前屏幕上的记号配置尚有问题，本单打印的是最近一次有效展开（{{ expansion.steps.length }} 个位置）。
        </p>

        <section class="sheet-section">
          <h2>一、实际演奏顺序（按排列从左到右阅读，换行处接续）</h2>
          <div class="p-seq">
            <template v-for="step in expansion.steps" :key="step.pos">
              <span
                v-if="step.pos > 1"
                class="p-conn"
                :class="{
                  'p-conn-linear': step.entry.kind === 'linear',
                  'p-conn-jump': step.entry.kind !== 'linear',
                }"
                :style="step.entry.kind !== 'linear'
                  ? { color: colorOfEntry(step.entry), borderColor: colorOfEntry(step.entry) }
                  : {}"
              >
                {{ connectorShort(step.entry, labelOf) }}
              </span>
              <span
                class="p-chip"
                :class="{
                  'p-chip-once': (expansion.positionsByMeasure[step.measureId]?.length ?? 0) === 1,
                  'p-chip-jump': step.entry.kind === 'repeat-jump' || step.entry.kind === 'volta-jump',
                  'p-chip-skip': step.entry.kind === 'volta-skip',
                }"
              >
                <span class="p-pos">#{{ step.pos }}</span>
                <span class="p-label">{{ step.label }}</span>
              </span>
            </template>
          </div>
          <p class="sheet-legend">
            图例：<b>→</b> 顺读；<b>↩ a→b</b> 从第 a 小节跳回第 b 小节；
            <b>⤳ 跳过第一房</b> 第二遍越过第一房直接进第二房；
            <span class="legend-once">加底纹的小节整曲只读一次</span>。
          </p>
        </section>

        <section class="sheet-section">
          <h2>二、跳转 / 跳过明细（箭头从哪小节到哪小节）</h2>
          <table class="jump-table">
            <thead>
              <tr>
                <th style="width: 42px">序</th>
                <th style="width: 90px">展开位置</th>
                <th style="width: 110px">类型</th>
                <th style="width: 120px">从 → 到</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(j, i) in expansion.jumpEntries" :key="`${j.pos}-${i}`">
                <td>{{ i + 1 }}</td>
                <td class="num">进入 #{{ j.pos }}</td>
                <td>
                  <span class="jump-type" :style="{ color: colorOfEntry(j.entry), borderColor: colorOfEntry(j.entry) }">
                    {{ typeName(j.entry) }}
                  </span>
                </td>
                <td class="num">
                  第 {{ labelOf(j.entry.fromMeasureId) }} → 第 {{ labelOf(j.entry.toMeasureId) }}
                </td>
                <td class="jump-text">{{ j.entry.text }}</td>
              </tr>
              <tr v-if="expansion.jumpEntries.length === 0">
                <td colspan="5" class="table-empty">本练习没有跳转记号。</td>
              </tr>
            </tbody>
          </table>
        </section>

        <section class="sheet-section">
          <h2>三、各小节出现次数与只读一次的小节</h2>
          <div class="once-box" v-if="readOnceRows.length">
            <strong>只读一次的小节：</strong>
            <span v-for="r in readOnceRows" :key="r.id" class="once-item">
              第 {{ r.label }} 小节（{{ r.reason }}）
            </span>
          </div>
          <table class="count-table">
            <thead>
              <tr>
                <th>原谱小节编号</th>
                <th style="width: 110px">出现次数</th>
                <th>在演奏顺序中的位置</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in measureRows" :key="r.id" :class="{ 'row-once': r.once }">
                <td class="num"><b>第 {{ r.label }} 小节</b></td>
                <td class="num">{{ r.positions.length }} 次</td>
                <td class="num positions-cell">#{{ r.positions.join('、#') }}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <footer class="sheet-footer">
          核对方法：沿第一部分的顺序逐节打勾；遇到彩色连接符按第二部分跳转；
          第三部分可确认每个编号小节的出现位置。
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.print-root {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(43, 38, 30, 0.55);
  overflow-y: auto;
  padding: 22px 16px 40px;
}
.print-toolbar {
  max-width: 860px;
  margin: 0 auto 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  background: #2f281c;
  color: #fbf7ee;
  border-radius: 12px;
  padding: 10px 16px;
  position: sticky;
  top: 10px;
  z-index: 2;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
}
.toolbar-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  color: #d8cdb2;
}
.toolbar-title strong {
  font-size: 15px;
  color: #fff;
}
.toolbar-actions {
  display: flex;
  gap: 10px;
  flex: none;
}

.print-sheet {
  max-width: 820px;
  margin: 0 auto;
  background: #fffdf8;
  border-radius: 6px;
  padding: 34px 40px 30px;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.3);
  color: #221d14;
  font-family: var(--font-sans);
}

.sheet-header {
  display: flex;
  justify-content: space-between;
  gap: 20px;
  border-bottom: 3px double #2f281c;
  padding-bottom: 14px;
  margin-bottom: 16px;
}
.sheet-title-block h1 {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 30px;
  letter-spacing: 0.08em;
}
.sheet-sub {
  margin: 6px 0 0;
  font-size: 13px;
  color: #6f6249;
  letter-spacing: 0.12em;
}
.sheet-meta {
  text-align: right;
  font-size: 12.5px;
  line-height: 1.7;
  color: #3a3122;
  flex: none;
}
.sheet-meta p { margin: 0; }
.fill-line { margin-top: 6px !important; }
.sheet-stale-note {
  background: #fff4e5;
  border: 1px solid #f0b48a;
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 12.5px;
  color: #9a3412;
}

.sheet-section {
  margin-bottom: 20px;
  break-inside: avoid;
}
.sheet-section h2 {
  font-size: 16px;
  margin: 0 0 10px;
  padding-left: 10px;
  border-left: 5px solid #b4452f;
  font-family: var(--font-serif);
}

.p-seq {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 4px;
  border: 1px solid #d8cdb2;
  border-radius: 10px;
  padding: 12px 10px;
  background: #fdfaf2;
}
.p-conn {
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
  border: 1.2px solid transparent;
  border-radius: 999px;
  padding: 2px 7px;
}
.p-conn-linear {
  color: #9a8a68;
  font-size: 14px;
  padding: 0 2px;
}
.p-conn-jump {
  background: #fff;
}
.p-chip {
  position: relative;
  width: 52px;
  min-height: 52px;
  border: 1.5px solid #b9ab8c;
  border-radius: 8px;
  background: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  break-inside: avoid;
}
.p-label {
  font-family: var(--font-serif);
  font-size: 24px;
  font-weight: 800;
  line-height: 1;
}
.p-pos {
  position: absolute;
  top: 2px;
  left: 5px;
  font-size: 8.5px;
  color: #9a8a68;
  font-weight: 700;
}
.p-chip-once {
  background: #eef4ff;
  border-color: #7d9cd6;
}
.p-chip-jump {
  border-color: #b45309;
  border-width: 2px;
}
.p-chip-skip {
  border-color: #be123c;
  border-width: 2px;
}
.sheet-legend {
  margin: 8px 2px 0;
  font-size: 11.5px;
  line-height: 1.9;
  color: #5c523c;
  overflow-wrap: break-word;
}
.legend-once {
  display: inline-block;
  background: #eef4ff;
  border: 1px solid #7d9cd6;
  border-radius: 4px;
  padding: 0 5px;
  font-weight: 700;
}

.jump-table,
.count-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}
.jump-table th,
.jump-table td,
.count-table th,
.count-table td {
  border: 1px solid #cbbf9f;
  padding: 7px 9px;
  text-align: left;
  vertical-align: top;
}
.jump-table thead th,
.count-table thead th {
  background: #efe7d2;
  font-size: 12px;
}
.num {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.jump-type {
  display: inline-block;
  border: 1.2px solid;
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 11px;
  font-weight: 800;
  white-space: nowrap;
}
.jump-text {
  line-height: 1.6;
  color: #3a3122;
}
.table-empty {
  text-align: center;
  color: #8a8175;
  padding: 16px;
}

.once-box {
  border: 1px solid #b9ccf7;
  background: #f2f6ff;
  border-radius: 10px;
  padding: 10px 14px;
  font-size: 12.5px;
  line-height: 1.9;
  margin-bottom: 12px;
}
.once-item {
  display: inline-block;
  margin-right: 14px;
  font-weight: 600;
  color: #1e3a8a;
}
.count-table .row-once td {
  background: #eef4ff;
}
.positions-cell {
  font-weight: 600;
}
.sheet-footer {
  margin-top: 18px;
  padding-top: 10px;
  border-top: 1px solid #cbbf9f;
  font-size: 11.5px;
  color: #6f6249;
  line-height: 1.7;
  text-align: center;
}
</style>
