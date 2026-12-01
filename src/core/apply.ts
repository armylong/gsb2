import type {
  Anchor,
  ApplyConflict,
  ApplyPlan,
  ApplyResult,
  ConflictCandidate,
  Decision,
  DocumentAnalysis,
  Hit,
  ParagraphDiffPreview,
  PlannedEdit,
  ReviewState,
  UndoBatch,
} from './types'
import type { ParagraphMeta } from './engine'
import { diffSegments } from './diff'

const ANCHOR_LENGTH = 18

export function makeAnchor(text: string, start: number, end: number): Anchor {
  return {
    before: text.slice(Math.max(0, start - ANCHOR_LENGTH), start),
    after: text.slice(end, Math.min(text.length, end + ANCHOR_LENGTH)),
    start,
    end,
  }
}

export function createDecision(
  hit: Hit,
  action: Decision['action'],
  text: string,
  options: { replacement?: string; note?: string; id: string; now: number },
): Decision {
  const replacement =
    action === 'replace' ? options.replacement ?? hit.recommended ?? hit.rulePreferred : undefined
  return {
    id: options.id,
    key: hit.key,
    paragraphId: hit.paragraphId,
    ruleId: hit.ruleId,
    ruleLabel: hit.ruleLabel,
    matchedText: hit.text,
    variantText: hit.variantText,
    kind: hit.kind === 'nested' ? hit.nestedKind ?? 'replace' : hit.kind,
    action,
    replacement,
    note: options.note,
    status: 'pending',
    decidedAt: options.now,
    anchor: makeAnchor(text, hit.start, hit.end),
    start: hit.start,
    end: hit.end,
  }
}

/** 人工重新定位：把决定挪到新位置并重写锚点。 */
export function relocateDecision(decision: Decision, text: string, start: number): Decision {
  const end = start + decision.matchedText.length
  return {
    ...decision,
    status: 'pending',
    start,
    end,
    anchor: makeAnchor(text, start, end),
  }
}

function wordChar(char: string | undefined): boolean {
  return !!char && /[A-Za-z0-9_]/.test(char)
}

function occurrences(text: string, needle: string, lang: 'zh' | 'en'): number[] {
  const positions: number[] = []
  if (!needle) return positions
  if (lang === 'zh') {
    let from = 0
    while (from <= text.length - needle.length) {
      const index = text.indexOf(needle, from)
      if (index === -1) break
      positions.push(index)
      from = index + 1
    }
    return positions
  }
  const lowerText = text.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  let from = 0
  while (from <= lowerText.length - lowerNeedle.length) {
    const index = lowerText.indexOf(lowerNeedle, from)
    if (index === -1) break
    if (!wordChar(text[index - 1]) && !wordChar(text[index + needle.length])) positions.push(index)
    from = index + 1
  }
  return positions
}

function anchorMatches(text: string, decision: Decision, start: number): boolean {
  const end = start + decision.matchedText.length
  const beforeOk =
    text.slice(Math.max(0, start - decision.anchor.before.length), start) === decision.anchor.before
  const afterOk = text.slice(end, end + decision.anchor.after.length) === decision.anchor.after
  return beforeOk && afterOk
}

function partialAnchorMatches(text: string, decision: Decision, start: number): boolean {
  const end = start + decision.matchedText.length
  const beforeOk =
    decision.anchor.before.length > 0 &&
    text.slice(Math.max(0, start - decision.anchor.before.length), start).endsWith(
      decision.anchor.before,
    )
  const afterOk =
    decision.anchor.after.length > 0 &&
    text.slice(end, end + decision.anchor.after.length).startsWith(decision.anchor.after)
  return beforeOk || afterOk
}

function contextWindow(text: string, start: number, end: number) {
  return {
    before: text.slice(Math.max(0, start - 36), start),
    after: text.slice(end, Math.min(text.length, end + 36)),
  }
}

function describeExpected(decision: Decision): string {
  return `${decision.anchor.before}【${decision.matchedText}】${decision.anchor.after}`
}

export interface PlanInput {
  decisions: Decision[]
  texts: Record<string, string>
  analysis: DocumentAnalysis
  paragraphs: ParagraphMeta[]
}

/**
 * 生成批改计划：
 * - 仅处理 pending 决定；
 * - 每条决定要求“原文 + 左右锚点”在当前段落里完全吻合，否则记为冲突，并把同段落的同词出现/当前分析命中
 *   列成重新定位候选；
 * - 同一段落内重叠的编辑记为冲突，要求先人工处理。
 */
export function buildApplyPlan(input: PlanInput): ApplyPlan {
  const edits: PlannedEdit[] = []
  const conflicts: ApplyConflict[] = []
  const pending = input.decisions.filter((decision) => decision.status === 'pending')
  const paragraphById = new Map(input.paragraphs.map((paragraph) => [paragraph.id, paragraph]))
  let eligibleKeepCount = 0

  const conflictFor = (
    decision: Decision,
    paragraph: ParagraphMeta,
    text: string,
    reason: ApplyConflict['reason'],
    message: string,
    candidates: ConflictCandidate[],
  ): ApplyConflict => ({
    decisionId: decision.id,
    decisionKey: decision.key,
    paragraphId: decision.paragraphId,
    paragraphTitle: paragraph.title,
    sectionTitle: paragraph.sectionTitle,
    reason,
    message,
    matchedText: decision.matchedText,
    expectedContext: describeExpected(decision),
    currentContext: `…${text.slice(Math.max(0, decision.start - 24), decision.start)}【原位置】${text.slice(
      decision.start + decision.matchedText.length,
      Math.min(text.length, decision.start + decision.matchedText.length + 24),
    )}…`,
    candidates,
  })

  const relocationCandidates = (
    decision: Decision,
    paragraph: ParagraphMeta,
    text: string,
  ): ConflictCandidate[] => {
    const candidates: ConflictCandidate[] = []
    const add = (start: number, note: string) => {
      const end = start + decision.matchedText.length
      if (candidates.some((candidate) => candidate.start === start && candidate.end === end)) return
      const context = contextWindow(text, start, end)
      candidates.push({
        start,
        end,
        text: text.slice(start, end),
        contextBefore: context.before,
        contextAfter: context.after,
        note,
      })
    }
    occurrences(text, decision.matchedText, paragraph.lang).forEach((start) => {
      if (anchorMatches(text, decision, start)) {
        add(start, '上下文完全吻合，可直接重新定位')
      } else if (partialAnchorMatches(text, decision, start)) {
        add(start, '部分上下文吻合，附近可能被编辑过')
      } else {
        add(start, '同词的其他出现')
      }
    })
    return candidates.sort((a, b) => {
      const rank = (candidate: ConflictCandidate) => {
        if (candidate.note?.includes('完全吻合')) return 0
        if (candidate.note?.includes('部分')) return 1
        return 2
      }
      return rank(a) - rank(b) || a.start - b.start
    })
  }

  pending.forEach((decision) => {
    const paragraph = paragraphById.get(decision.paragraphId)
    const text = input.texts[decision.paragraphId]
    if (!paragraph || text === undefined) return
    const exact =
      text.slice(decision.start, decision.start + decision.matchedText.length) ===
        decision.matchedText && anchorMatches(text, decision, decision.start)
    if (!exact) {
      conflicts.push(
        conflictFor(
          decision,
          paragraph,
          text,
          'anchor-changed',
          `“${decision.matchedText}”附近的文字已被编辑，原锚点不吻合，请人工重新定位后再应用。`,
          relocationCandidates(decision, paragraph, text),
        ),
      )
      return
    }
    if (decision.action === 'keep') {
      eligibleKeepCount += 1
      return
    }
    const edit: PlannedEdit = {
      decisionId: decision.id,
      decisionKey: decision.key,
      paragraphId: decision.paragraphId,
      start: decision.start,
      end: decision.start + decision.matchedText.length,
      from: decision.matchedText,
      to: decision.replacement ?? '',
      ruleId: decision.ruleId,
    }
    if (edit.to === edit.from) return
    const overlap = edits.find(
      (existing) =>
        existing.paragraphId === edit.paragraphId &&
        edit.start < existing.end &&
        edit.end > existing.start,
    )
    if (overlap) {
      conflicts.push(
        conflictFor(
          decision,
          paragraph,
          text,
          'overlap',
          `与同段落内另一处批改（${overlap.from} → ${overlap.to}）重叠，请先处理其中一处。`,
          [],
        ),
      )
      return
    }
    edits.push(edit)
  })

  const affected = new Map<string, PlannedEdit[]>()
  edits.forEach((edit) => {
    const list = affected.get(edit.paragraphId) ?? []
    list.push(edit)
    affected.set(edit.paragraphId, list)
  })

  const paragraphIndex = new Map(input.paragraphs.map((paragraph, index) => [paragraph.id, index]))
  const previews: ParagraphDiffPreview[] = []
  affected.forEach((paragraphEdits, paragraphId) => {
    const paragraph = paragraphById.get(paragraphId)!
    const before = input.texts[paragraphId]
    const after = applyEditsToText(before, paragraphEdits)
    previews.push({
      paragraphId,
      sectionId: paragraph.sectionId,
      sectionType: paragraph.sectionType,
      sectionTitle: paragraph.sectionTitle,
      paragraphTitle: paragraph.title,
      before,
      after,
      segments: diffSegments(before, after),
      editCount: paragraphEdits.length,
    })
  })
  previews.sort(
    (a, b) => (paragraphIndex.get(a.paragraphId) ?? 0) - (paragraphIndex.get(b.paragraphId) ?? 0),
  )

  return {
    edits,
    conflicts,
    previews,
    paragraphCount: previews.length,
    pendingKeepCount: eligibleKeepCount,
  }
}

export function applyEditsToText(text: string, edits: PlannedEdit[]): string {
  const ordered = [...edits].sort((a, b) => b.start - a.start)
  let result = text
  ordered.forEach((edit) => {
    result = result.slice(0, edit.start) + edit.to + result.slice(edit.end)
  })
  return result
}



/**
 * 提交计划：应用替换、把保留决定标记为 kept、冲突保持 pending。
 * 同段落其他决定的偏移量随编辑长度差平移，保证下一次应用仍能吻合。
 * 整批改动连同“改动前的正文/决定”写入 undo 批次，支持一键撤回。
 */
export function executeApply(
  state: ReviewState,
  plan: ApplyPlan,
  options: { now: number; label?: string },
): ApplyResult {
  const paragraphIds = [...new Set(plan.edits.map((edit) => edit.paragraphId))]
  const beforeTexts: Record<string, string> = {}
  const afterTexts: Record<string, string> = {}
  paragraphIds.forEach((paragraphId) => {
    const before = state.texts[paragraphId]
    const edits = plan.edits.filter((edit) => edit.paragraphId === paragraphId)
    beforeTexts[paragraphId] = before
    afterTexts[paragraphId] = applyEditsToText(before, edits)
  })

  const appliedIds = new Set(plan.edits.map((edit) => edit.decisionId))
  const pendingKeeps = state.decisions.filter(
    (decision) =>
      decision.status === 'pending' &&
      decision.action === 'keep' &&
      plan.edits.every((edit) => edit.decisionId !== decision.id) &&
      !plan.conflicts.some((conflict) => conflict.decisionId === decision.id),
  )
  const keptIds = new Set(pendingKeeps.map((decision) => decision.id))

  const nextDecisions = state.decisions.map((decision) => {
    const after = afterTexts[decision.paragraphId]
    if (appliedIds.has(decision.id)) {
      const edit = plan.edits.find((item) => item.decisionId === decision.id)!
      const start = edit.start
      const end = start + edit.to.length
      return {
        ...decision,
        status: 'applied' as const,
        appliedAt: options.now,
        start,
        end,
        anchor: makeAnchor(after, start, end),
      }
    }
    if (keptIds.has(decision.id)) {
      const shifted = shiftPosition(decision, editsOf(plan, decision.paragraphId), after)
      return {
        ...decision,
        status: 'kept' as const,
        appliedAt: options.now,
        ...(shifted ?? {}),
      }
    }
    if (after !== undefined) {
      const shifted = shiftPosition(decision, editsOf(plan, decision.paragraphId), after)
      if (shifted) return { ...decision, ...shifted }
    }
    return decision
  })

  const previousUndo = state.undo ?? []
  const decisionsBefore = cloneDecisions(state.decisions)
  const decisionsAfter = cloneDecisions(nextDecisions)

  const batch: UndoBatch = {
    id: `undo-${options.now}-${previousUndo.length + 1}`,
    at: options.now,
    label:
      options.label ??
      `批量应用：替换 ${plan.edits.length} 处${
        pendingKeeps.length ? `，保留 ${pendingKeeps.length} 处` : ''
      }${plan.conflicts.length ? `，冲突 ${plan.conflicts.length} 处` : ''}`,
    paragraphIds,
    beforeTexts,
    afterTexts,
    decisionsBefore,
    decisionsAfter,
  }

  return {
    state: {
      texts: { ...state.texts, ...afterTexts },
      decisions: nextDecisions,
      undo: [...previousUndo, batch],
    },
    batch,
    appliedCount: plan.edits.length,
    keptCount: pendingKeeps.length,
    conflictCount: plan.conflicts.length,
  }
}

function editsOf(plan: ApplyPlan, paragraphId: string): PlannedEdit[] {
  return plan.edits.filter((edit) => edit.paragraphId === paragraphId)
}

function shiftPosition(
  decision: Decision,
  edits: PlannedEdit[],
  afterText: string | undefined,
): { start: number; end: number; anchor: Anchor } | undefined {
  if (!afterText) return undefined
  const delta = edits
    .filter((edit) => edit.end <= decision.start)
    .reduce((sum, edit) => sum + (edit.to.length - (edit.end - edit.start)), 0)
  if (delta === 0) return undefined
  const start = decision.start + delta
  const end = decision.end + delta
  if (start < 0 || end > afterText.length) return undefined
  return { start, end, anchor: makeAnchor(afterText, start, end) }
}

export function undoLast(state: ReviewState): ReviewState {
  const batch = state.undo[state.undo.length - 1]
  if (!batch) return state
  const texts = { ...state.texts }
  batch.paragraphIds.forEach((paragraphId) => {
    if (paragraphId in batch.beforeTexts) texts[paragraphId] = batch.beforeTexts[paragraphId]
  })
  return {
    texts,
    decisions: cloneDecisions(batch.decisionsBefore),
    undo: state.undo.slice(0, -1),
  }
}

export function cloneDecisions(decisions: Decision[]): Decision[] {
  return decisions.map((decision) => ({
    ...decision,
    anchor: { ...decision.anchor },
  }))
}
