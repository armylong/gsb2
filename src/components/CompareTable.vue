<script setup lang="ts">
import { computed } from 'vue'
import type { Config, NodeStates, LonghandProp } from '../cascade/types'
import { resolveNode } from '../cascade/engine'
import type { PropReport } from '../cascade/verify'
import { normalizeValue } from '../cascade/color'
import { getNodeDef } from '../data/tree'

const props = defineProps<{
  nodeId: string
  configA: Config
  configB: Config
  states: NodeStates
  hoveredA: string | null
  hoveredB: string | null
  reportA?: Record<LonghandProp, PropReport>
  reportB?: Record<LonghandProp, PropReport>
}>()

const resA = computed(() => resolveNode(props.configA, props.nodeId, { states: props.states, hoveredId: props.hoveredA }))
const resB = computed(() => resolveNode(props.configB, props.nodeId, { states: props.states, hoveredId: props.hoveredB }))

const nodeLabel = computed(() => getNodeDef(props.nodeId)?.label ?? props.nodeId)

function winnerText(res: ReturnType<typeof resolveNode>, prop: LonghandProp): string {
  const pr = res.props[prop]
  if (pr.winner) return pr.winner.rule.selector
  if (pr.inherited) return `继承自 ${pr.inherited.rule.selector}`
  return '浏览器初始值'
}

function winnerRuleTitle(res: ReturnType<typeof resolveNode>, prop: LonghandProp): string {
  const pr = res.props[prop]
  if (pr.winner) return pr.winner.rule.title
  if (pr.inherited) return `继承：${pr.inherited.rule.title}`
  return '无规则'
}

function cellColor(side: 'A' | 'B', prop: 'color' | 'background-color' | 'border-color'): string {
  const r = (side === 'A' ? props.reportA : props.reportB)?.[prop]
  return r?.browserNorm ?? ''
}

function borderComposite(side: 'A' | 'B'): { text: string; color: string; width: string; style: string } {
  const r = side === 'A' ? props.reportA : props.reportB
  if (!r) return { text: '实测等待中…', color: '', width: '', style: '' }
  const w = r['border-width']?.browserRaw ?? ''
  const s = r['border-style']?.browserRaw ?? ''
  const c = r['border-color']?.browserRaw ?? ''
  return { text: `${w} ${s} ${c}`, color: r['border-color']?.browserNorm ?? '', width: w, style: s }
}

interface Row {
  key: string
  label: string
  kind: 'color' | 'bg' | 'border'
  aValue: string
  bValue: string
  aSwatch?: string
  bSwatch?: string
  aWinner: string
  bWinner: string
  aTitle: string
  bTitle: string
  same: boolean | null
}

const rows = computed<Row[]>(() => {
  const aColor = props.reportA?.color
  const bColor = props.reportB?.color
  const colorSame = aColor && bColor ? aColor.browserNorm === bColor.browserNorm : null
  const aBg = props.reportA?.['background-color']
  const bBg = props.reportB?.['background-color']
  const bgSame = aBg && bBg ? aBg.browserNorm === bBg.browserNorm : null
  const ba = borderComposite('A')
  const bb = borderComposite('B')
  const borderSame =
    props.reportA && props.reportB
      ? normalizeValue('border-width', ba.width) === normalizeValue('border-width', bb.width) &&
        ba.style === bb.style &&
        ba.color === bb.color
      : null

  return [
    {
      key: 'color',
      label: '前景 color',
      kind: 'color',
      aValue: props.reportA?.color?.browserRaw ?? '…',
      bValue: props.reportB?.color?.browserRaw ?? '…',
      aSwatch: cellColor('A', 'color'),
      bSwatch: cellColor('B', 'color'),
      aWinner: winnerText(resA.value, 'color'),
      bWinner: winnerText(resB.value, 'color'),
      aTitle: winnerRuleTitle(resA.value, 'color'),
      bTitle: winnerRuleTitle(resB.value, 'color'),
      same: colorSame,
    },
    {
      key: 'bg',
      label: '底色 background',
      kind: 'bg',
      aValue: props.reportA?.['background-color']?.browserRaw ?? '…',
      bValue: props.reportB?.['background-color']?.browserRaw ?? '…',
      aSwatch: cellColor('A', 'background-color'),
      bSwatch: cellColor('B', 'background-color'),
      aWinner: winnerText(resA.value, 'background-color'),
      bWinner: winnerText(resB.value, 'background-color'),
      aTitle: winnerRuleTitle(resA.value, 'background-color'),
      bTitle: winnerRuleTitle(resB.value, 'background-color'),
      same: bgSame,
    },
    {
      key: 'border',
      label: '边线 border',
      kind: 'border',
      aValue: ba.text,
      bValue: bb.text,
      aSwatch: ba.color,
      bSwatch: bb.color,
      aWinner: winnerText(resA.value, 'border-color'),
      bWinner: winnerText(resB.value, 'border-color'),
      aTitle: `${winnerRuleTitle(resA.value, 'border-color')}（宽/样式见实测）`,
      bTitle: `${winnerRuleTitle(resB.value, 'border-color')}（宽/样式见实测）`,
      same: borderSame,
    },
  ]
})

const changedCount = computed(() => rows.value.filter((r) => r.same === false).length)
</script>

<template>
  <section class="compare-table-card panel">
    <header class="ct-head">
      <div>
        <h3>逐属性对照 · 当前对应节点：{{ nodeLabel }}</h3>
        <p>数值取自两侧真实 <code>getComputedStyle</code>；规则来源由级联引擎给出。两侧节点结构与点击状态同步。</p>
      </div>
      <span class="ct-summary" :class="changedCount ? 'ct-diff' : 'ct-same'">
        {{ changedCount ? `有 ${changedCount} 项不同` : '三项当前一致' }}
      </span>
    </header>

    <div class="ct-table-wrap">
      <table class="ct-table">
        <thead>
          <tr>
            <th class="ct-col-prop">比较项</th>
            <th class="ct-col-side">A · 锁定参照</th>
            <th class="ct-col-side">B · 实时换序</th>
            <th class="ct-col-verdict">结论</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.key">
            <th class="ct-prop-cell">
              <span class="ct-prop-label">{{ row.label }}</span>
            </th>
            <td class="ct-side-cell">
              <div class="ct-value-line">
                <span v-if="row.aSwatch" class="swatch" :style="{ background: row.aSwatch }"></span>
                <code class="ct-value">{{ row.aValue }}</code>
              </div>
              <div class="ct-winner" :title="row.aTitle">
                <code>{{ row.aWinner }}</code>
                <span>{{ row.aTitle }}</span>
              </div>
            </td>
            <td class="ct-side-cell ct-side-b">
              <div class="ct-value-line">
                <span v-if="row.bSwatch" class="swatch" :style="{ background: row.bSwatch }"></span>
                <code class="ct-value">{{ row.bValue }}</code>
              </div>
              <div class="ct-winner" :title="row.bTitle">
                <code>{{ row.bWinner }}</code>
                <span>{{ row.bTitle }}</span>
              </div>
            </td>
            <td class="ct-verdict-cell">
              <span v-if="row.same === true" class="badge badge-ok">相同</span>
              <span v-else-if="row.same === false" class="badge badge-bad">不同</span>
              <span v-else class="badge badge-muted">实测中</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style>
.compare-table-card {
  padding: 16px;
}
.ct-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.ct-head h3 {
  font-size: 15px;
  font-weight: 900;
}
.ct-head p {
  font-size: 12px;
  color: var(--ink-3);
  margin-top: 3px;
}
.ct-summary {
  font-size: 12px;
  font-weight: 800;
  padding: 6px 12px;
  border-radius: 999px;
  white-space: nowrap;
}
.ct-same {
  background: var(--ok-soft);
  color: var(--ok);
  border: 1px solid #a7f3d0;
}
.ct-diff {
  background: var(--bad-soft);
  color: var(--bad);
  border: 1px solid #fecaca;
}
.ct-table-wrap {
  overflow-x: auto;
}
.ct-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  min-width: 760px;
}
.ct-table th,
.ct-table td {
  text-align: left;
  vertical-align: top;
  padding: 12px 14px;
  border-bottom: 1px solid var(--line);
}
.ct-table thead th {
  font-size: 12px;
  color: var(--ink-3);
  font-weight: 800;
  background: var(--panel-2);
}
.ct-table thead th:first-child {
  border-radius: 9px 0 0 0;
}
.ct-table thead th:last-child {
  border-radius: 0 9px 0 0;
}
.ct-prop-cell {
  width: 110px;
}
.ct-prop-label {
  font-size: 13px;
  font-weight: 900;
  color: var(--ink);
}
.ct-col-verdict,
.ct-verdict-cell {
  width: 90px;
  text-align: center;
}
.ct-verdict-cell {
  text-align: center;
}
.ct-side-cell {
  width: 38%;
}
.ct-side-b {
  background: rgba(79, 70, 229, 0.025);
}
.ct-value-line {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ct-value {
  font-size: 12.5px;
  font-weight: 700;
  white-space: normal;
  word-break: break-all;
}
.ct-winner {
  margin-top: 7px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11px;
  color: var(--ink-3);
}
.ct-winner code {
  font-size: 11px;
  align-self: flex-start;
}
</style>
