import { reactive } from 'vue'
import type { Config, LonghandProp, NodeStates } from './types'
import { TRACKED_PROPS } from './types'
import { resolveNode } from './engine'
import { normalizeValue } from './color'
import { ALL_NODES } from '../data/tree'
import type { CaseCheck } from '../data/cases'

/** paneId -> nodeId -> prop -> 引擎/浏览器对照结果 */
export interface PropReport {
  engineValue: string
  browserRaw: string
  browserNorm: string
  match: boolean | null
  effectiveRuleId: string | null
  source: 'decl' | 'inherit' | 'initial'
}

export type PaneReport = Record<string, Record<LonghandProp, PropReport>>

export const paneReports = reactive<Record<string, PaneReport>>({})

function readComputedProp(cs: CSSStyleDeclaration, prop: LonghandProp): string {
  switch (prop) {
    case 'color':
      return cs.color
    case 'background-color':
      return cs.backgroundColor
    case 'border-color':
      return cs.borderTopColor
    case 'border-width':
      return cs.borderTopWidth
    case 'border-style':
      return cs.borderTopStyle
  }
}

/**
 * 对一个预览窗格跑全量核验：
 * 用我们的引擎算每个节点每个属性的“应有值”，再读真实浏览器计算值对照。
 * 结果写入响应式 paneReports，检查器上的一致/不符徽标来自这里。
 */
export async function verifyPane(
  paneId: string,
  root: HTMLElement,
  config: Config,
  states: NodeStates,
  hoveredId: string | null,
): Promise<PaneReport> {
  // 等一帧，确保刚注入的样式与状态类已经生效
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

  const report: PaneReport = {}
  for (const node of ALL_NODES) {
    const el = root.querySelector<HTMLElement>(`[data-node-id="${node.id}"]`)
    if (!el) continue
    const resolution = resolveNode(config, node.id, { states, hoveredId })
    const cs = getComputedStyle(el)
    const nodeReport = {} as Record<LonghandProp, PropReport>

    for (const prop of TRACKED_PROPS) {
      const pr = resolution.props[prop]
      const browserRaw = readComputedProp(cs, prop)
      const browserNorm = normalizeValue(prop, browserRaw)

      let engineRaw = ''
      let effectiveRuleId: string | null = null
      let source: PropReport['source'] = 'initial'

      if (pr.winner) {
        engineRaw = pr.winner.decl.value
        effectiveRuleId = pr.winner.rule.id
        source = 'decl'
      } else if (pr.inherited) {
        engineRaw = pr.inherited.decl.value
        effectiveRuleId = pr.inherited.rule.id
        source = 'inherit'
      }

      let match: boolean | null = null
      if (source !== 'initial' && engineRaw) {
        match = normalizeValue(prop, engineRaw) === browserNorm
      }

      nodeReport[prop] = {
        engineValue: engineRaw || '（无声明）',
        browserRaw,
        browserNorm,
        match,
        effectiveRuleId,
        source,
      }
    }
    report[node.id] = nodeReport
  }

  paneReports[paneId] = report
  return report
}

export interface CheckResult {
  check: CaseCheck
  pass: boolean
  /** 实测归一化值 */
  actual: string
  expectedText: string
  winnerOk: boolean | null
  valueOk: boolean | null
  effectiveRuleId: string | null
  detail: string
}

/** 评估单条样例检查（调用前需已把 check.state 写入 states 并等待 DOM 更新） */
export function evaluateCheck(
  check: CaseCheck,
  config: Config,
  states: NodeStates,
  hoveredId: string | null,
  root: HTMLElement,
): CheckResult {
  const el = root.querySelector<HTMLElement>(`[data-node-id="${check.nodeId}"]`)
  if (!el) {
    return {
      check,
      pass: false,
      actual: '元素不存在',
      expectedText: check.expectValue ?? check.expectWinner ?? '',
      winnerOk: null,
      valueOk: null,
      effectiveRuleId: null,
      detail: '预览中找不到目标节点',
    }
  }

  const resolution = resolveNode(config, check.nodeId, { states, hoveredId })
  const pr = resolution.props[check.prop]
  const cs = getComputedStyle(el)
  const browserRaw = readComputedProp(cs, check.prop)
  const browserNorm = normalizeValue(check.prop, browserRaw)

  const effective = pr.winner ?? pr.inherited
  const effectiveRuleId = effective?.rule.id ?? null
  const engineNorm = effective ? normalizeValue(check.prop, effective.decl.value) : null

  let valueOk: boolean | null = null
  if (check.expectValue !== undefined) {
    valueOk = normalizeValue(check.prop, check.expectValue) === browserNorm
  }
  let winnerOk: boolean | null = null
  if (check.expectWinner) {
    winnerOk = effectiveRuleId === check.expectWinner
  }

  const pass = (valueOk ?? true) && (winnerOk ?? true)
  const detailParts: string[] = []
  if (check.expectValue !== undefined) {
    detailParts.push(`期望 ${check.expectValue} / 实测 ${browserRaw}`)
  }
  if (check.expectWinner) {
    detailParts.push(
      check.expectWinner === effectiveRuleId
        ? `生效规则 ${check.expectWinner} ✓`
        : `期望规则 ${check.expectWinner}，实际生效 ${effectiveRuleId ?? '初始值'}`,
    )
  }
  if (engineNorm && check.expectValue !== undefined) {
    detailParts.push(`引擎预测 ${engineNorm}（${engineNorm === browserNorm ? '与浏览器一致' : '与浏览器不一致'}）`)
  }

  return {
    check,
    pass,
    actual: browserRaw,
    expectedText: check.expectValue ?? check.expectWinner ?? '',
    winnerOk,
    valueOk,
    effectiveRuleId,
    detail: detailParts.join('；'),
  }
}

export function waitFrames(frames = 2): Promise<void> {
  return new Promise((resolve) => {
    let n = 0
    const tick = () => {
      n++
      if (n >= frames) resolve()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

export function waitMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}
