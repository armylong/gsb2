import { describe, expect, it } from 'vitest'
import { analyze, flattenParagraphs, paragraphTexts, summarizeHits } from '../src/core/engine'
import { CORPUS } from '../src/core/fixtures'
import { TERM_RULES } from '../src/core/glossary'
import {
  buildApplyPlan,
  createDecision,
  executeApply,
  relocateDecision,
  undoLast,
} from '../src/core/apply'
import { diffSegments } from '../src/core/diff'
import { buildExport, exportDecisionsCsv, exportJson } from '../src/core/export'
import { runSelfChecks } from '../src/core/scenarios'
import type { Decision, ReviewState } from '../src/core/types'

const texts = paragraphTexts(CORPUS)
const paragraphs = flattenParagraphs(CORPUS.sections)

function fresh(textsOverride: Record<string, string> = texts) {
  return analyze(CORPUS, TERM_RULES, textsOverride)
}

function hit(analysis: ReturnType<typeof fresh>, paragraphId: string, ruleId: string, nth = 0) {
  const matches = (analysis.byParagraph[paragraphId] ?? []).filter((item) => item.ruleId === ruleId)
  const found = matches[nth]
  if (!found) throw new Error(`no hit ${paragraphId} ${ruleId}`)
  return found
}

function makeDecision(
  analysis: ReturnType<typeof fresh>,
  paragraphId: string,
  ruleId: string,
  replaceText: string,
  now = 1,
): Decision {
  const target = hit(analysis, paragraphId, ruleId)
  return createDecision(target, 'replace', texts[paragraphId], {
    id: `d-${target.key}`,
    now,
    replacement: replaceText,
  })
}

function plan(state: ReviewState, analysis = fresh(state.texts)) {
  return buildApplyPlan({
    decisions: state.decisions,
    texts: state.texts,
    analysis,
    paragraphs,
  })
}

describe('engine: 命中识别', () => {
  it('把每个命中归入五类之一，并给出候选替换', () => {
    const analysis = fresh()
    const summary = summarizeHits(analysis.hits)
    expect(summary.replace).toBeGreaterThan(0)
    expect(summary.allowed).toBeGreaterThan(0)
    expect(summary.preferred).toBeGreaterThan(0)
    expect(summary.parenthetical).toBeGreaterThan(0)
    expect(summary.nested).toBeGreaterThan(0)
    for (const item of analysis.hits) {
      expect(['preferred', 'allowed', 'replace', 'parenthetical', 'nested']).toContain(item.kind)
      if (item.kind === 'replace' || item.kind === 'allowed') {
        expect(item.actionable).toBe(true)
      }
    }
  })

  it('同一段落的判定次序可回查，并且同一条命中的 order 唯一', () => {
    const analysis = fresh()
    for (const [, trace] of Object.entries(analysis.paragraphTrace)) {
      const orders = trace.map((entry) => entry.order)
      expect(new Set(orders).size).toBe(orders.length)
      expect(trace.filter((entry) => entry.verdict === 'selected').length).toBeGreaterThan(0)
    }
  })
})

describe('规则重叠的判定次序', () => {
  it('通用“账号”规则与法律“账户”规则在同位置重叠时，窄范围规则胜出', () => {
    const analysis = fresh()
    const legal = hit(analysis, 'p-legal-scope', 'zh-account-legal')
    const trace = analysis.paragraphTrace['p-legal-scope']
    const legalEntry = trace.find((entry) => entry.candidateKey === legal.key)!
    const globalEntry = trace.find((entry) => entry.ruleId === 'zh-account-global')!
    expect(legalEntry.verdict).toBe('selected')
    expect(globalEntry.verdict).toBe('rejected')
    expect(legalEntry.order).toBeLessThan(globalEntry.order)
  })

  it('指南语境下同一写法归通用规则', () => {
    const analysis = fresh()
    const guide = hit(analysis, 'p-ready', 'zh-account-global')
    expect(guide.kind).toBe('replace')
    expect(guide.recommended).toBe('账号')
  })
})

describe('长词嵌短词', () => {
  it('“数据看板”整段被识别，内层“看板”仅作为 nested 展示', () => {
    const analysis = fresh()
    const outer = hit(analysis, 'p-analytics', 'zh-dashboard')
    const inner = (analysis.byParagraph['p-analytics'] ?? []).find(
      (item) => item.ruleId === 'zh-panel' && item.start === 3,
    )!
    expect(outer.start).toBe(1)
    expect(outer.end).toBe(5)
    expect(inner.kind).toBe('nested')
    expect(inner.actionable).toBe(false)
    expect(inner.enclosing?.text).toBe('数据看板')
  })

  it('英文长词包含短术语时同样只处理最长匹配', () => {
    const analysis = fresh()
    const admin = hit(analysis, 'p-en-dash', 'en-admin-dashboard')
    const nested = (analysis.byParagraph['p-en-dash'] ?? []).find(
      (item) => item.ruleId === 'en-dashboard' && item.kind === 'nested',
    )!
    expect(admin.text).toBe('admin dashboard')
    expect(nested.enclosing?.text).toBe('admin dashboard')
  })
})

describe('括号内特许简写', () => {
  it('紧跟全称的括号简写为 parenthetical，括号外为 replace', () => {
    const analysis = fresh()
    const items = (analysis.byParagraph['p-kb'] ?? []).filter((item) => item.ruleId === 'zh-kb')
    const paren = items.find((item) => item.kind === 'parenthetical')!
    const outside = items.find((item) => item.kind === 'replace')!
    expect(paren.text).toBe('KB')
    expect(outside.text).toBe('KB')
    expect(paren.start).toBeLessThan(outside.start)
  })
})

describe('重复出现的同一句', () => {
  it('首现为 origin，后续为 duplicate，二者各有独立决定', () => {
    const analysis = fresh()
    const origin = hit(analysis, 'p-signin', 'zh-console')
    const duplicate = hit(analysis, 'p-signin-repeat', 'zh-console')
    expect(origin.repeat?.role).toBe('origin')
    expect(duplicate.repeat?.role).toBe('duplicate')
    expect(duplicate.repeat?.originParagraphId).toBe('p-signin')
    const decisions = [
      createDecision(origin, 'replace', texts['p-signin'], { id: 'a', now: 1 }),
      createDecision(duplicate, 'replace', texts['p-signin-repeat'], { id: 'b', now: 2 }),
    ]
    const state: ReviewState = { texts: { ...texts }, decisions, undo: [] }
    const applied = executeApply(state, plan(state), { now: 3 })
    expect(applied.state.texts['p-signin']).toContain('控制台')
    expect(applied.state.texts['p-signin-repeat']).toContain('控制台')
  })
})

describe('批量应用与撤回', () => {
  it('应用只替换待处理决定，保留其它命中', () => {
    const analysis = fresh()
    const decision = makeDecision(analysis, 'p-ready', 'zh-account-global', '账号')
    const state: ReviewState = { texts: { ...texts }, decisions: [decision], undo: [] }
    const result = executeApply(state, plan(state, analysis), { now: 2 })
    expect(result.appliedCount).toBe(1)
    expect(result.state.texts['p-ready']).toBe(
      texts['p-ready'].replace('帐号', '账号'),
    )
    expect(result.state.decisions[0].status).toBe('applied')
  })

  it('保留决定标记为 kept，且不改正文', () => {
    const analysis = fresh()
    const target = hit(analysis, 'p-admin', 'zh-console')
    const decision: Decision = { ...createDecision(target, 'keep', texts['p-admin'], { id: 'k', now: 1 }) }
    const state: ReviewState = { texts: { ...texts }, decisions: [decision], undo: [] }
    const result = executeApply(state, plan(state, analysis), { now: 2 })
    expect(result.keptCount).toBe(1)
    expect(result.state.texts['p-admin']).toBe(texts['p-admin'])
    expect(result.state.decisions[0].status).toBe('kept')
  })

  it('撤回后正文与决定回到批改前', () => {
    const analysis = fresh()
    const decision = makeDecision(analysis, 'p-ready', 'zh-account-global', '账号')
    const state: ReviewState = { texts: { ...texts }, decisions: [decision], undo: [] }
    const result = executeApply(state, plan(state, analysis), { now: 2 })
    const undone = undoLast(result.state)
    expect(undone.texts['p-ready']).toBe(texts['p-ready'])
    expect(undone.decisions[0].status).toBe('pending')
    expect(undone.undo.length).toBe(0)
  })

  it('同段落的其它 pending 决定会随编辑长度差平移', () => {
    const analysis = fresh()
    const first = hit(analysis, 'p-ready', 'zh-account-global')
    const second = hit(analysis, 'p-ready', 'zh-console')
    const replaceLonger = createDecision(first, 'replace', texts['p-ready'], {
      id: 'a',
      now: 1,
      replacement: '这是一个更长的替换文本',
    })
    const keepSecond = createDecision(second, 'keep', texts['p-ready'], { id: 'b', now: 1 })
    const state: ReviewState = { texts: { ...texts }, decisions: [replaceLonger, keepSecond], undo: [] }
    const result = executeApply(state, plan(state, analysis), { now: 2 })
    const kept = result.state.decisions.find((item) => item.id === 'b')!
    const expectedStart = second.start + ('这是一个更长的替换文本'.length - first.text.length)
    expect(kept.start).toBe(expectedStart)
  })
})

describe('人工改文冲突', () => {
  it('锚点被破坏时报冲突，并给出重新定位候选', () => {
    const analysis = fresh()
    const decision = makeDecision(analysis, 'p-ready', 'zh-account-global', '账号')
    const editedTexts = {
      ...texts,
      'p-ready': texts['p-ready'].replace('已加入团队空间', '已手动加入团队空间'),
    }
    const state: ReviewState = { texts: editedTexts, decisions: [decision], undo: [] }
    const conflictPlan = buildApplyPlan({
      decisions: state.decisions,
      texts: state.texts,
      analysis: fresh(editedTexts),
      paragraphs,
    })
    expect(conflictPlan.conflicts).toHaveLength(1)
    expect(conflictPlan.conflicts[0].reason).toBe('anchor-changed')
    expect(conflictPlan.edits).toHaveLength(0)
    expect(conflictPlan.conflicts[0].candidates.length).toBeGreaterThan(0)
  })

  it('重新定位后可应用，且撤回恢复到人工编辑后的正文', () => {
    const analysis = fresh()
    const decision = makeDecision(analysis, 'p-ready', 'zh-account-global', '账号')
    const editedTexts = {
      ...texts,
      'p-ready': texts['p-ready'].replace('已加入团队空间', '已手动加入团队空间'),
    }
    const state: ReviewState = { texts: editedTexts, decisions: [decision], undo: [] }
    const conflictPlan = buildApplyPlan({
      decisions: state.decisions,
      texts: state.texts,
      analysis: fresh(editedTexts),
      paragraphs,
    })
    const candidate = conflictPlan.conflicts[0].candidates.find((item) =>
      item.note?.includes('部分'),
    )!
    const relocated = relocateDecision(decision, editedTexts['p-ready'], candidate.start)
    const relocatedState: ReviewState = { texts: editedTexts, decisions: [relocated], undo: [] }
    const applied = executeApply(relocatedState, plan(relocatedState, fresh(editedTexts)), {
      now: 3,
    })
    expect(applied.state.texts['p-ready']).toContain('账号')
    expect(applied.state.texts['p-ready']).toContain('已手动加入')
    const undone = undoLast(applied.state)
    expect(undone.texts['p-ready']).toBe(editedTexts['p-ready'])
    expect(undone.decisions[0].status).toBe('pending')
  })

  it('同一段落内重叠的批改被列为 conflict，而不是硬写', () => {
    const analysis = fresh()
    const outer = hit(analysis, 'p-analytics', 'zh-dashboard')
    const inner = (analysis.byParagraph['p-analytics'] ?? []).find(
      (item) => item.ruleId === 'zh-panel' && item.start === 3,
    )!
    const outerDecision = createDecision(outer, 'replace', texts['p-analytics'], {
      id: 'a',
      now: 1,
      replacement: '数据面板',
    })
    // 强行构造一个内层决定，验证编辑器拒绝重叠写入
    const innerDecision = createDecision(inner, 'replace', texts['p-analytics'], {
      id: 'b',
      now: 1,
      replacement: '面板',
    })
    const state: ReviewState = { texts: { ...texts }, decisions: [outerDecision, innerDecision], undo: [] }
    const result = buildApplyPlan({
      decisions: state.decisions,
      texts: state.texts,
      analysis,
      paragraphs,
    })
    expect(result.edits).toHaveLength(1)
    expect(result.conflicts.length).toBeGreaterThan(0)
    expect(result.conflicts.some((conflict) => conflict.reason === 'overlap')).toBe(true)
  })
})

describe('导出与本地草稿', () => {
  it('导出保留段落归属，决定能映射回所属段落', () => {
    const analysis = fresh()
    const decision = makeDecision(analysis, 'p-legal-scope', 'zh-account-legal', '账户')
    const state = { texts: { ...texts }, decisions: [decision], undo: [] }
    const payload = buildExport(
      'fixture',
      paragraphs.map((paragraph) => ({
        id: paragraph.id,
        sectionId: paragraph.sectionId,
        sectionType: paragraph.sectionType,
        sectionTitle: paragraph.sectionTitle,
        title: paragraph.title,
        text: texts[paragraph.id],
      })),
      state,
      '2026-12-02T00:00:00.000Z',
    )
    const legal = payload.paragraphs.find((paragraph) => paragraph.paragraphId === 'p-legal-scope')!
    expect(legal.sectionTitle).toBe('服务条款')
    expect(legal.decisionIds).toContain(decision.id)
    const parsed = JSON.parse(exportJson(payload))
    expect(parsed.decisions[0].paragraphId).toBe('p-legal-scope')
    const csv = exportDecisionsCsv(payload)
    expect(csv.split('\n')[0]).toContain('paragraph_id')
    expect(csv).toContain('服务条款')
  })

  it('diff 能标出替换发生的片段', () => {
    const before = '打开控制面板后使用帐号登录。'
    const after = '打开控制台后使用账号登录。'
    const segments = diffSegments(before, after)
    expect(segments.some((segment) => segment.type === 'del')).toBe(true)
    expect(segments.some((segment) => segment.type === 'ins')).toBe(true)
  })
})

describe('样例自检', () => {
  it('五组样例全部通过', () => {
    const scenarios = runSelfChecks()
    expect(scenarios).toHaveLength(5)
    for (const scenario of scenarios) {
      for (const check of scenario.checks) {
        expect(check.ok, `${scenario.title} / ${check.title}: ${check.detail}`).toBe(true)
      }
    }
  })
})
