import type {
  Config,
  Decl,
  LonghandProp,
  MatchContext,
  RuleDef,
  Specificity,
} from './types'
import { TRACKED_PROPS } from './types'
import { matchRuleSelector, specificityText, type TreeIndex } from './selector'
import { TREE_INDEX, getNodeDef } from '../data/tree'

export interface OrderedRule {
  rule: RuleDef
  /** 在生成样式表中的全局序号（仅统计启用的组与规则），从 0 开始 */
  order: number
  groupTitle: string
  groupEnabled: boolean
}

/** 按配置顺序展开所有“真正进样式表”的规则 */
export function flattenEnabled(config: Config): OrderedRule[] {
  const out: OrderedRule[] = []
  let order = 0
  for (const group of config.groups) {
    if (!group.enabled) continue
    for (const rule of group.rules) {
      if (!rule.enabled) continue
      out.push({ rule, order: order++, groupTitle: group.title, groupEnabled: true })
    }
  }
  return out
}

/** 生成注入预览的真实 CSS；scope 是作用到预览根的属性选择器，给每条选择器加统一前缀 */
export function buildStyleCss(config: Config, scope: string): string {
  const lines: string[] = []
  for (const group of config.groups) {
    if (!group.enabled) continue
    for (const rule of group.rules) {
      if (!rule.enabled) continue
      const selectors = rule.selector
        .split(',')
        .map((s) => `${scope} ${s.trim()}`)
        .join(',\n')
      lines.push(`/* [${group.title}] ${rule.title} */`)
      lines.push(`${selectors} {`)
      lines.push(`  ${rule.css}`)
      lines.push(`}`)
    }
  }
  return lines.join('\n')
}

export interface RankedDecl {
  key: string
  rule: RuleDef
  groupTitle: string
  decl: Decl
  /** 样式表序号，越大越靠后 */
  order: number
  specificity: Specificity
}

export interface InheritanceSource {
  nodeId: string
  nodeLabel: string
  rule: RuleDef
  groupTitle: string
  decl: Decl
  /** 从当前节点到来源节点经过的层名 */
  path: string[]
}

export interface PropResolution {
  prop: LonghandProp
  /** 命中当前元素且声明了该属性的全部声明，按级联优先级从高到低 */
  candidates: RankedDecl[]
  winner: RankedDecl | null
  /** 本层没有任何声明时，沿父链找到的继承来源（仅可继承属性有意义） */
  inherited: InheritanceSource | null
}

export interface NonMatchingRule {
  rule: RuleDef
  groupTitle: string
  reason: string
}

export interface DisabledRule {
  rule: RuleDef
  groupTitle: string
  groupDisabled: boolean
}

export interface NodeResolution {
  nodeId: string
  props: Record<LonghandProp, PropResolution>
  /** 选择器命中当前节点的所有启用规则（无论是否声明追踪属性） */
  matchedRules: RankedRuleMatch[]
  /** 启用但选择器未命中 */
  nonMatching: NonMatchingRule[]
  /** 被关闭的规则（组关或单条关），不参与比较 */
  disabled: DisabledRule[]
}

export interface RankedRuleMatch {
  rule: RuleDef
  groupTitle: string
  order: number
  specificity: Specificity
}

function specCompare(a: Specificity, b: Specificity): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return b[i] - a[i] // 大者优先 → 返回差值反向用于排序
  }
  return 0
}

/**
 * CSS 作者样式级联比较：
 * 1) !important 优先于普通声明；
 * 2) 特异性高者胜；
 * 3) 特异性相同，样式表中靠后者胜。
 */
export function rankDeclarations(decls: RankedDecl[]): RankedDecl[] {
  return [...decls].sort((a, b) => {
    if (a.decl.important !== b.decl.important) {
      return a.decl.important ? -1 : 1 // important 排前面
    }
    const sp = specCompare(a.specificity, b.specificity)
    if (sp !== 0) return sp
    return b.order - a.order // 靠后（order 大）排前面
  })
}

const INHERITABLE: ReadonlySet<LonghandProp> = new Set<LonghandProp>(['color'])

function candidatesForProp(
  prop: LonghandProp,
  nodeId: string,
  ordered: OrderedRule[],
  index: TreeIndex,
  ctx: MatchContext,
): RankedDecl[] {
  const found: RankedDecl[] = []
  for (const item of ordered) {
    const outcome = matchRuleSelector(item.rule.selector, nodeId, index, ctx)
    if (!outcome.matches) continue
    for (const decl of item.rule.decls) {
      if (decl.prop !== prop) continue
      found.push({
        key: `${item.rule.id}::${prop}`,
        rule: item.rule,
        groupTitle: item.groupTitle,
        decl,
        order: item.order,
        specificity: outcome.specificity,
      })
    }
  }
  return rankDeclarations(found)
}

function findInheritedSource(
  prop: LonghandProp,
  nodeId: string,
  ordered: OrderedRule[],
  index: TreeIndex,
  ctx: MatchContext,
): InheritanceSource | null {
  if (!INHERITABLE.has(prop)) return null
  let cur = index.parentOf(nodeId)
  const path: string[] = []
  while (cur) {
    const def = getNodeDef(cur)
    if (def) path.unshift(def.label)
    const cands = candidatesForProp(prop, cur, ordered, index, ctx)
    if (cands.length) {
      const w = cands[0]
      return {
        nodeId: cur,
        nodeLabel: def?.label ?? cur,
        rule: w.rule,
        groupTitle: w.groupTitle,
        decl: w.decl,
        path,
      }
    }
    cur = index.parentOf(cur)
  }
  return null
}

export function resolveNode(
  config: Config,
  nodeId: string,
  ctx: MatchContext,
  index: TreeIndex = TREE_INDEX,
): NodeResolution {
  const ordered = flattenEnabled(config)

  const props = {} as Record<LonghandProp, PropResolution>
  for (const prop of TRACKED_PROPS) {
    const candidates = candidatesForProp(prop, nodeId, ordered, index, ctx)
    const winner = candidates[0] ?? null
    const inherited = winner ? null : findInheritedSource(prop, nodeId, ordered, index, ctx)
    props[prop] = { prop, candidates, winner, inherited }
  }

  // 规则级别的命中/未命中/关闭清单
  const matchedRules: RankedRuleMatch[] = []
  const nonMatching: NonMatchingRule[] = []
  for (const item of ordered) {
    const outcome = matchRuleSelector(item.rule.selector, nodeId, index, ctx)
    if (outcome.matches) {
      matchedRules.push({
        rule: item.rule,
        groupTitle: item.groupTitle,
        order: item.order,
        specificity: outcome.specificity,
      })
    } else {
      nonMatching.push({ rule: item.rule, groupTitle: item.groupTitle, reason: outcome.reason ?? '选择器不匹配' })
    }
  }
  matchedRules.sort((a, b) => a.order - b.order)

  const disabled: DisabledRule[] = []
  for (const group of config.groups) {
    for (const rule of group.rules) {
      if (!group.enabled || !rule.enabled) {
        disabled.push({ rule, groupTitle: group.title, groupDisabled: !group.enabled })
      }
    }
  }

  return { nodeId, props, matchedRules, nonMatching, disabled }
}

/** 给某条落败声明生成一句具体原因 */
export function describeLoss(winner: RankedDecl, loser: RankedDecl): string {
  const wImp = winner.decl.important
  const lImp = loser.decl.important
  if (!lImp && wImp) {
    return '普通声明：对方带 !important，重要声明整体优先，不看特异性和先后。'
  }
  if (lImp && !wImp) {
    return '异常：该声明带 !important 却未获胜，请检查排序逻辑。'
  }
  const ws = winner.specificity
  const ls = loser.specificity
  const cmp = specCompare(ws, ls)
  if (cmp < 0) {
    return `特异性 ${specificityText(ls)} 低于获胜规则 ${specificityText(ws)}（ID/类/类型计数逐项比较）。`
  }
  if (cmp > 0) {
    return `特异性 ${specificityText(ls)} 反而更高，却排在后面——通常是比较基准有误。`
  }
  if (loser.order < winner.order) {
    return `特异性相同 ${specificityText(ls)}，但它在样式表中位于第 ${loser.order + 1} 条，获胜规则在第 ${winner.order + 1} 条；同特异性时后者生效。`
  }
  return '同级比较中排在后面。'
}

export function cloneConfig(config: Config): Config {
  return JSON.parse(JSON.stringify(config)) as Config
}
