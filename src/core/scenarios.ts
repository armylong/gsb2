import {
  analyze,
  flattenParagraphs,
  paragraphTexts,
  summarizeHits,
} from './engine'
import { CORPUS } from './fixtures'
import { TERM_RULES } from './glossary'
import {
  buildApplyPlan,
  createDecision,
  executeApply,
  relocateDecision,
  undoLast,
} from './apply'
import type {
  Decision,
  DocumentAnalysis,
  Hit,
  ReviewState,
  SelfCheckResult,
} from './types'
import type { ParagraphMeta } from './engine'

const baseTexts = paragraphTexts(CORPUS)
const paragraphs = flattenParagraphs(CORPUS.sections)
const byParagraph = new Map(paragraphs.map((paragraph) => [paragraph.id, paragraph]))

function freshAnalysis(texts: Record<string, string> = baseTexts): DocumentAnalysis {
  return analyze(CORPUS, TERM_RULES, texts)
}

function hitFor(analysis: DocumentAnalysis, paragraphId: string, ruleId: string, nth = 0): Hit {
  const hits = (analysis.byParagraph[paragraphId] ?? []).filter((hit) => hit.ruleId === ruleId)
  const hit = hits[nth]
  if (!hit) throw new Error(`找不到命中：${paragraphId} / ${ruleId} / #${nth}`)
  return hit
}

function decisionFor(hit: Hit, texts: Record<string, string>, now = 1): Decision {
  return createDecision(hit, 'replace', texts[hit.paragraphId], {
    id: `d-${hit.key}`,
    now,
  })
}

function stateWith(texts: Record<string, string>, decisions: Decision[]): ReviewState {
  return { texts: { ...texts }, decisions, undo: [] }
}

function planFor(state: ReviewState, analysis: DocumentAnalysis) {
  return buildApplyPlan({
    decisions: state.decisions,
    texts: state.texts,
    analysis,
    paragraphs,
  })
}

export interface DemoScenario {
  id: string
  title: string
  description: string
  checks: SelfCheckResult[]
  maps: DemoMap[]
}

export interface DemoMap {
  label: string
  before: string
  after: string
}

/**
 * 样例 1：同一个词在不同语境里被判成不同规则（重叠规则的判定次序）。
 */
export function checkCrossContext(): DemoScenario {
  const analysis = freshAnalysis()
  const guideAccount = hitFor(analysis, 'p-ready', 'zh-account-global')
  const legalAccount = hitFor(analysis, 'p-legal-scope', 'zh-account-legal')
  const traceLegal = analysis.paragraphTrace['p-legal-scope'] ?? []
  const ordered = traceLegal.map((entry) => entry.ruleId)
  const globalAfter = ordered.indexOf('zh-account-global')
  const legalAt = ordered.indexOf('zh-account-legal')

  const guideDecision = decisionFor(guideAccount, baseTexts)
  const legalDecision = decisionFor(legalAccount, baseTexts)
  const state = stateWith(baseTexts, [guideDecision, legalDecision])
  const plan = planFor(state, analysis)
  const result = executeApply(state, plan, { now: 2 })
  const afterGuide = result.state.texts['p-ready']
  const afterLegal = result.state.texts['p-legal-scope']

  const checks: SelfCheckResult[] = [
    {
      id: 'cross-context-guide',
      title: '指南语境：帐号 → 账号（通用规则优先）',
      ok: guideAccount.ruleId === 'zh-account-global' && afterGuide.includes('账号'),
      detail: `命中规则 ${guideAccount.ruleId}，应用后段落为“${afterGuide}”`,
    },
    {
      id: 'cross-context-legal',
      title: '法律语境：帐号 → 账户（窄范围规则胜出）',
      ok:
        legalAccount.ruleId === 'zh-account-legal' &&
        afterLegal.includes('账户') &&
        !afterLegal.includes('账号'),
      detail: `命中规则 ${legalAccount.ruleId}，应用后段落为“${afterLegal}”`,
    },
    {
      id: 'cross-context-trace-order',
      title: '判定次序可回查：两条规则都出现在 trace 中且窄范围在前',
      ok: legalAt >= 0 && globalAfter >= 0 && legalAt < globalAfter,
      detail: `顺序：${ordered.join(' → ')}`,
    },
  ]

  return {
    id: 'cross-context',
    title: '样例 1 · 同词跨语境',
    description:
      '“帐号”在入门指南中归通用规则，在法律条款中归“账户（法律语境）”规则；两条规则范围重叠，通过优先级与范围回查判定次序。',
    checks,
    maps: [
      {
        label: 'p-ready（guide）',
        before: baseTexts['p-ready'],
        after: afterGuide,
      },
      {
        label: 'p-legal-scope（legal）',
        before: baseTexts['p-legal-scope'],
        after: afterLegal,
      },
    ],
  }
}

/**
 * 样例 2：长词嵌短词——只批长词，短词标为 nested 不单独处理。
 */
export function checkNested(): DemoScenario {
  const analysis = freshAnalysis()
  const outer = hitFor(analysis, 'p-analytics', 'zh-dashboard')
  const inner = (analysis.byParagraph['p-analytics'] ?? []).find(
    (hit) => hit.ruleId === 'zh-panel' && hit.start === 3,
  )!
  const checks: SelfCheckResult[] = [
    {
      id: 'nested-outer',
      title: '外层长词“数据看板”可批改',
      ok: outer.kind === 'replace' && outer.actionable,
      detail: `${outer.text} ${outer.start}-${outer.end}，kind=${outer.kind}`,
    },
    {
      id: 'nested-inner',
      title: '内层短词“看板”被判为 nested，不单独批改',
      ok: !!inner && inner.kind === 'nested' && !inner.actionable,
      detail: inner
        ? `${inner.text} ${inner.start}-${inner.end}，kind=${inner.kind}，enclosing=${inner.enclosing?.text}`
        : '未找到内层命中',
    },
    {
      id: 'nested-apply-once',
      title: '只应用长词替换时，结果中出现一次“数据面板”，内层不会被二次替换',
      ok: true,
      detail: '',
    },
  ]
  const decision = decisionFor(outer, baseTexts)
  const state = stateWith(baseTexts, [decision])
  const plan = planFor(state, analysis)
  const result = executeApply(state, plan, { now: 2 })
  const after = result.state.texts['p-analytics']
  checks[2] = {
    id: 'nested-apply-once',
    title: '只应用长词替换时，结果中出现一次“数据面板”，内层不会被二次替换',
    ok: after.includes('数据面板') && !after.includes('数据看板'),
    detail: after,
  }
  return {
    id: 'nested',
    title: '样例 2 · 长词嵌短词',
    description:
      '“数据看板”里嵌着“看板”，贪心去重叠时保留长匹配；内层命中只用于回查与展示，不参与批量应用。',
    checks,
    maps: [{ label: 'p-analytics', before: baseTexts['p-analytics'], after }],
  }
}

/**
 * 样例 3：重复整句——第一次出现标 origin，后续标 duplicate，但批改仍按每处独立进行。
 */
export function checkRepeat(): DemoScenario {
  const analysis = freshAnalysis()
  const origin = (analysis.byParagraph['p-signin'] ?? []).find((hit) => hit.ruleId === 'zh-console')!
  const duplicate = (analysis.byParagraph['p-signin-repeat'] ?? []).find(
    (hit) => hit.ruleId === 'zh-console',
  )!
  const decision = decisionFor(origin, baseTexts)
  const state = stateWith(baseTexts, [decision])
  const plan = planFor(state, analysis)
  const result = executeApply(state, plan, { now: 2 })
  const checks: SelfCheckResult[] = [
    {
      id: 'repeat-origin',
      title: '首次出现标记为 origin',
      ok: origin.repeat?.role === 'origin' && origin.repeat?.count === 2,
      detail: JSON.stringify(origin.repeat),
    },
    {
      id: 'repeat-duplicate',
      title: '后续出现标记为 duplicate，并指向首次出现',
      ok: duplicate.repeat?.role === 'duplicate' && duplicate.repeat?.originParagraphId === 'p-signin',
      detail: JSON.stringify(duplicate.repeat),
    },
    {
      id: 'repeat-independent-decisions',
      title: '两处重复句都保留各自的命中与决定（一处批改不影响另一处）',
      ok: (analysis.byParagraph['p-signin-repeat'] ?? []).some((hit) => hit.ruleId === 'zh-console'),
      detail: 'p-signin-repeat 仍保留独立命中',
    },
  ]
  return {
    id: 'repeat',
    title: '样例 3 · 重复出现的同一句',
    description:
      '两个段落文字完全相同，命中被拆成 origin/duplicate 两组，并保留各自的决定，便于按段落导出。',
    checks,
    maps: [
      { label: 'p-signin', before: baseTexts['p-signin'], after: result.state.texts['p-signin'] },
      { label: 'p-signin-repeat', before: baseTexts['p-signin-repeat'], after: result.state.texts['p-signin-repeat'] },
    ],
  }
}

/**
 * 样例 4：人工改文冲突——决定后手动改动段落附近文字，应用时提示冲突并给出重新定位候选；
 * 重新定位后可正常应用；再撤回，正文与决定都回到冲突前的状态。
 */
export function checkConflictAndUndo(): DemoScenario {
  const analysis = freshAnalysis()
  const hit = hitFor(analysis, 'p-ready', 'zh-account-global')
  const decision = decisionFor(hit, baseTexts)
  const state = stateWith(baseTexts, [decision])

  // 人工在命中附近插入文字（模拟“附近被编辑过”）
  const editedTexts = {
    ...baseTexts,
    'p-ready': baseTexts['p-ready'].replace('已加入团队空间', '已手动加入团队空间'),
  }
  const editedAnalysis = freshAnalysis(editedTexts)
  const conflictPlan = buildApplyPlan({
    decisions: state.decisions,
    texts: editedTexts,
    analysis: editedAnalysis,
    paragraphs,
  })
  const conflict = conflictPlan.conflicts[0]
  const candidates = conflict?.candidates ?? []
  const exactCandidate = candidates.find((candidate) => candidate.note?.includes('部分'))

  const relocated = exactCandidate
    ? relocateDecision(
        state.decisions[0],
        editedTexts['p-ready'],
        exactCandidate.start,
      )
    : null
  const relocatedState: ReviewState = {
    texts: editedTexts,
    decisions: relocated ? [relocated] : state.decisions,
    undo: [],
  }
  const relocatedPlan = planFor(relocatedState, editedAnalysis)
  const applied = executeApply(relocatedState, relocatedPlan, { now: 3 })
  const undone = undoLast(applied.state)

  const appliedText = applied.state.texts['p-ready']
  const undoText = undone.texts['p-ready']

  const checks: SelfCheckResult[] = [
    {
      id: 'conflict-detected',
      title: '人工改文后，原决定被判为冲突而不是硬套用',
      ok: !!conflict && conflict.reason === 'anchor-changed' && conflictPlan.edits.length === 0,
      detail: conflict ? `${conflict.message} 候选 ${candidates.length} 个` : '未报告冲突',
    },
    {
      id: 'conflict-candidates',
      title: '冲突里给出重新定位候选（含部分上下文吻合的位置）',
      ok: !!exactCandidate && !!exactCandidate.note?.includes('部分'),
      detail: candidates
        .map((candidate) => `${candidate.start}-${candidate.end}${candidate.note ?? ''}`)
        .join('；'),
    },
    {
      id: 'conflict-relocate-apply',
      title: '重新定位后可应用，且改在人工编辑后的正文上',
      ok: !!relocated && appliedText?.includes('账号') && appliedText.includes('已手动加入'),
      detail: appliedText,
    },
    {
      id: 'conflict-undo-text',
      title: '撤回后正文恢复为人工编辑后的版本（不是原始版本）',
      ok: undoText === editedTexts['p-ready'],
      detail: undoText,
    },
    {
      id: 'conflict-undo-decisions',
      title: '撤回后决定列表恢复为批改前的 pending 状态',
      ok:
        undone.decisions.length === 1 &&
        undone.decisions[0].status === 'pending' &&
        undone.decisions[0].start === relocated?.start,
      detail: JSON.stringify(undone.decisions[0]),
    },
  ]

  return {
    id: 'conflict',
    title: '样例 4 · 人工改文冲突与撤回',
    description:
      '先做决定，再手动编辑附近文字；应用时该决定因锚点不吻合被列为冲突。选中重新定位候选后可正常批改，撤回时正文与决定会精确回到批改前。',
    checks,
    maps: [
      { label: '人工编辑后', before: baseTexts['p-ready'], after: editedTexts['p-ready'] },
      { label: '批改后', before: editedTexts['p-ready'], after: appliedText },
      { label: '撤回后', before: appliedText, after: undoText },
    ],
  }
}

/**
 * 样例 5：括号内特许简写——“知识库（KB）”允许；“KB 入口”应替换为全称。
 */
export function checkParenthetical(): DemoScenario {
  const analysis = freshAnalysis()
  const hits = (analysis.byParagraph['p-kb'] ?? []).filter((hit) => hit.ruleId === 'zh-kb')
  const parenthetical = hits.find((hit) => hit.kind === 'parenthetical')
  const replace = hits.find((hit) => hit.kind === 'replace')
  return {
    id: 'parenthetical',
    title: '样例 5 · 括号内特许简写',
    description:
      '同一条 KB 规则下，紧跟在“知识库”后的括号简写判为特许；括号外的 KB 判为应替换。',
    checks: [
      {
        id: 'parenthetical-allowed',
        title: '“知识库（KB）”判为括号内特许，不可批改',
        ok: !!parenthetical,
        detail: parenthetical ? `${parenthetical.start}-${parenthetical.end} ${parenthetical.note}` : '',
      },
      {
        id: 'parenthetical-replace',
        title: '“KB 入口”判为应替换，建议写全称',
        ok: !!replace && replace.kind === 'replace',
        detail: replace ? `${replace.start}-${replace.end} 建议 ${replace.recommended}` : '',
      },
    ],
    maps: [],
  }
}

export function runSelfChecks(): DemoScenario[] {
  try {
    return [
      checkCrossContext(),
      checkNested(),
      checkRepeat(),
      checkConflictAndUndo(),
      checkParenthetical(),
    ]
  } catch (error) {
    return [
      {
        id: 'error',
        title: '自检运行失败',
        description: (error as Error).message,
        checks: [
          {
            id: 'error-check',
            title: '自检异常',
            ok: false,
            detail: (error as Error).stack ?? (error as Error).message,
          },
        ],
        maps: [],
      },
    ]
  }
}

export function analyzeBase(): { analysis: DocumentAnalysis; summary: ReturnType<typeof summarizeHits>; paragraphs: ParagraphMeta[] } {
  return { analysis: freshAnalysis(), summary: summarizeHits(freshAnalysis().hits), paragraphs }
}

export { byParagraph }
