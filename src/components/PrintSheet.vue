<script setup lang="ts">
import { computed } from 'vue'
import type { Branch, Frame, PatternDef } from '../types'
import { PALETTE, RULES } from '../domain/colors'
import { finishedFrame } from '../domain/engine'
import PatternSvg from './PatternSvg.vue'

const props = defineProps<{
  branch: Branch
  pattern: PatternDef
  frames: Frame[]
}>()

const rule = computed(() => RULES[props.branch.ruleId])
const finished = computed(() => finishedFrame(props.frames))

const nowText = computed(() => {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
})

const groupRows = computed(() =>
  props.pattern.groups.map((g) => ({
    group: g,
    nos: props.pattern.regions
      .filter((r) => r.group === g)
      .map((r) => r.no)
      .sort((a, b) => a - b),
  })),
)

function stepName(i: number): string {
  const s = props.branch.steps[i]
  if (!s) return ''
  if (s.type === 'wax') return '盖蜡'
  if (s.type === 'unwax') return '去蜡'
  return `浸染（${PALETTE[s.dye ?? 'white'].name}）`
}

function stepTarget(i: number): string {
  const s = props.branch.steps[i]
  if (!s || s.type === 'dye') return '全布，仅露色区变色'
  const nos = s.regionIds
    .map((id) => props.pattern.regions.find((r) => r.id === id)?.no)
    .filter((n): n is number => typeof n === 'number')
    .sort((a, b) => a - b)
  return nos.length <= 14 ? nos.join('、') : `${nos.slice(0, 14).join('、')} 等 ${nos.length} 区`
}
</script>

<template>
  <div class="print-sheet">
    <header class="sheet-head">
      <h2>蜡染课堂练习单</h2>
      <table class="head-meta">
        <tbody>
          <tr><th>花样</th><td>{{ pattern.name }}（{{ pattern.regions.length }} 个区域）</td><th>分支存档</th><td>{{ branch.name }}</td></tr>
          <tr><th>颜色映射</th><td>{{ rule.name }}</td><th>打印时间</th><td>{{ nowText }}</td></tr>
          <tr><th>工序步数</th><td>{{ branch.steps.length }} 步</td><th>初始布底</th><td>{{ PALETTE[pattern.baseColor].name }}布</td></tr>
        </tbody>
      </table>
      <p class="sheet-rule-note">{{ rule.description }}</p>
    </header>

    <section>
      <h3>一、逐步样子（斜线＝蜡层保护区，黑白打印仍可辨认）</h3>
      <div class="sheet-grid">
        <figure v-for="(frame, i) in frames" :key="i" class="sheet-cell">
          <PatternSvg :pattern="pattern" :frame="frame" :show-labels="true" />
          <figcaption>
            <strong v-if="i === 0">初始布底</strong>
            <template v-else>第 {{ i }} 步 · {{ stepName(i - 1) }}</template>
            <span v-if="i > 0" class="cell-target">{{ stepTarget(i - 1) }}</span>
          </figcaption>
        </figure>
      </div>
    </section>

    <section>
      <h3>二、全部去蜡后的成品</h3>
      <figure class="sheet-cell final-cell">
        <PatternSvg :pattern="pattern" :frame="finished" :show-labels="true" />
        <figcaption>去蜡只移除保护层，不改变任何区域已经留下的颜色</figcaption>
      </figure>
    </section>

    <section>
      <h3>三、编号对照表</h3>
      <table class="index-table">
        <thead>
          <tr><th>组别</th><th>区域编号</th></tr>
        </thead>
        <tbody>
          <tr v-for="row in groupRows" :key="row.group">
            <td>{{ row.group }}</td>
            <td>{{ row.nos.join('、') }}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <footer class="sheet-legend">
      <span><i class="legend-box hatch"></i>蜡层保护区（斜线）</span>
      <span><i class="legend-box"></i>裸露布面（浸染会变色）</span>
      <span>区域内数字＝区域编号，与上表对照</span>
    </footer>
  </div>
</template>

<style scoped>
.print-sheet {
  display: none;
}

@media print {
  .print-sheet {
    display: block;
    color: #000;
    font-size: 12px;
    line-height: 1.5;
  }
  .print-sheet section {
    break-inside: avoid-page;
  }
  .print-sheet h3 {
    break-after: avoid;
  }
  .sheet-head h2 {
    margin: 0 0 8px;
    font-size: 20px;
  }
  .head-meta {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 6px;
  }
  .head-meta th,
  .head-meta td {
    border: 1px solid #999;
    padding: 3px 8px;
    text-align: left;
    font-weight: normal;
  }
  .head-meta th {
    background: #eee;
    font-weight: 700;
    width: 90px;
  }
  .sheet-rule-note {
    margin: 4px 0 10px;
    color: #333;
    font-size: 11px;
  }
  h3 {
    font-size: 14px;
    margin: 14px 0 8px;
    border-bottom: 1.5px solid #000;
    padding-bottom: 2px;
  }
  .sheet-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
  }
  .sheet-cell {
    margin: 0;
    border: 1px solid #999;
    break-inside: avoid;
    page-break-inside: avoid;
    padding: 6px;
  }
  .sheet-cell figcaption {
    font-size: 11px;
    margin-top: 4px;
    display: flex;
    flex-direction: column;
  }
  .cell-target {
    color: #333;
  }
  .final-cell {
    width: 240px;
  }
  .index-table {
    width: 100%;
    border-collapse: collapse;
  }
  .index-table th,
  .index-table td {
    border: 1px solid #999;
    padding: 4px 8px;
    text-align: left;
    vertical-align: top;
  }
  .index-table th {
    background: #eee;
  }
  .sheet-legend {
    margin-top: 14px;
    display: flex;
    gap: 18px;
    flex-wrap: wrap;
    font-size: 11px;
  }
  .legend-box {
    display: inline-block;
    width: 16px;
    height: 16px;
    border: 1px solid #555;
    margin-right: 4px;
    vertical-align: -3px;
    background: #fff;
  }
  .legend-box.hatch {
    background: repeating-linear-gradient(45deg, #fff 0 2px, #555 2px 4px);
  }
}
</style>
