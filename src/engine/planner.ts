import type {
  DiffRow,
  PlanProblem,
  PlanStep,
  ResolvedLook,
  ShowDef,
  ShowTransition,
  TransitionPlan,
} from './types'
import { covers, resolveLook, samePosition, sortByLayer } from './wardrobe'

function stepKey(s: PlanStep): string {
  return `${s.action}:${s.item.id}:${s.temp ? 't' : 'n'}`
}

function makeStep(action: PlanStep['action'], item: PlanStep['item'], cost: number, detail: string, temp = false): PlanStep {
  return { action, item, cost, detail, temp, order: 0 }
}

function canAddNow(item: PlanStep['item'], worn: PlanStep['item'][]): boolean {
  return !worn.some((other) => {
    if (other.id === item.id) return false
    if (item.incompatibleWith?.includes(other.id) || other.incompatibleWith?.includes(item.id)) return true
    if (covers(other, item)) return true
    return samePosition(item, other)
  })
}

function canRemoveNow(item: PlanStep['item'], worn: PlanStep['item'][]): boolean {
  if (item.locked) return false
  return !worn.some((other) => other.id !== item.id && covers(other, item))
}

function simulate(sequence: PlanStep[], start: PlanStep['item'][]): string[] {
  let worn = [...start]
  const errors: string[] = []
  for (const s of sequence) {
    if (s.action === 'add') {
      if (!canAddNow(s.item, worn)) errors.push(`「${s.item.name}」到第 ${s.order} 步还加不上去`)
      worn = [...worn, s.item]
    } else {
      const target = worn.find((it) => it.id === s.item.id)
      if (!target) {
        errors.push(`「${s.item.name}」到第 ${s.order} 步已不在身上`)
        continue
      }
      if (!canRemoveNow(target, worn)) errors.push(`「${s.item.name}」到第 ${s.order} 步还取不下来`)
      worn = worn.filter((it) => it.id !== s.item.id)
    }
  }
  return errors
}

function finalIdsOk(sequence: PlanStep[], start: PlanStep['item'][], target: ResolvedLook): boolean {
  let worn = [...start]
  for (const s of sequence) {
    if (s.action === 'add') worn = [...worn, s.item]
    else worn = worn.filter((it) => it.id !== s.item.id)
  }
  const ids = worn.map((w) => w.id).sort().join(',')
  const want = target.items.map((w) => w.id).sort().join(',')
  return ids === want
}

/**
 * 从 A 套换到 B 套：
 * 1. 交集保留不动
 * 2. 保留外层挡住内层更换时，外层先临时取下、换完复位
 * 3. 真正离开的件按层序取下（外层先动）
 * 4. 目标新增的件按层序穿上（内层先穿）
 */
export function planTransition(
  _show: ShowDef,
  from: ResolvedLook,
  to: ResolvedLook,
  options: { allowTemporary?: boolean } = {},
): TransitionPlan {
  const allowTemporary = options.allowTemporary ?? true
  const problems: PlanProblem[] = []
  const notes: string[] = []

  for (const msg of [...from.badSubs, ...to.badSubs]) problems.push({ code: 'bad-sub', message: msg })
  for (const inv of to.invalidated) {
    notes.push(`目标套里「${inv.item.name}」因替用品「${inv.by.name}」而不适用，不会穿`)
  }
  for (const m of to.missingCompanions) {
    problems.push({
      code: 'missing-companion',
      itemId: m.item.id,
      message: `目标套缺搭配件「${m.item.name}」（由「${m.requiredBy.name}」需要）`,
    })
  }

  const toIds = new Set(to.items.map((it) => it.id))

  const kept = from.items.filter((it) => toIds.has(it.id))
  const leaving = from.items.filter((it) => !toIds.has(it.id))
  const entering = to.items.filter((it) => !from.items.some((f) => f.id === it.id))

  // 目标里自相冲突：同位置同层、或一件压住另一件却都要求穿着
  for (let i = 0; i < to.items.length; i++) {
    for (let j = i + 1; j < to.items.length; j++) {
      const a = to.items[i]
      const b = to.items[j]
      if (samePosition(a, b)) {
        problems.push({
          code: 'self-conflict',
          itemId: b.id,
          message: `目标套里「${a.name}」和「${b.name}」占同一个位置，换装无解`,
        })
      }
    }
  }

  // 需要临时让位的保留件：它压着一件要离开的件，或压着一件要新穿进去的内层
  const needsLift = (k: ResolvedLook['items'][number]) =>
    leaving.some((l) => covers(k, l)) || entering.some((e) => covers(k, e))
  const tempKept = allowTemporary ? kept.filter(needsLift) : []
  const blockedByKept = allowTemporary ? [] : kept.filter(needsLift)

  for (const k of blockedByKept) {
    problems.push({
      code: 'blocked',
      itemId: k.id,
      message: `「${k.name}」还压着一层要换的件，但本轮不允许临时取下，换装无解`,
    })
  }

  for (const item of leaving) {
    if (item.locked) {
      problems.push({
        code: 'locked',
        itemId: item.id,
        message: `「${item.name}」是锁定件，取不下来；这套换装不可行`,
      })
    }
  }

  const removals: PlanStep[] = []

  // 临时让位：外层先动
  const temps = [...tempKept].sort((a, b) => b.layer - a.layer)
  for (const item of temps) {
    removals.push(makeStep('remove', item, item.cost, `先临时取下「${item.name}」，给内层让路`, true))
  }

  // 真正离开的件：外层先动
  const leavingSorted = [...leaving].sort((a, b) => b.layer - a.layer)
  for (const item of leavingSorted) {
    if (item.locked) {
      removals.push(makeStep('remove', item, item.cost, `锁定件「${item.name}」在短换装里取不下来，这一步没有可行替代`))
      continue
    }
    const inner = tempKept.some((k) => covers(k, item))
    removals.push(
      makeStep(
        'remove',
        item,
        item.cost,
        inner ? `取下内层「${item.name}」（外层的「${tempKept.find((k) => covers(k, item))!.name}」已先让位）` : `取下「${item.name}」`,
      ),
    )
  }

  // 新增：内层先穿
  const additions: PlanStep[] = []
  for (const item of sortByLayer(entering, 'inner-first')) {
    const missing = (item.requires ?? []).filter(
      (r) => !to.items.some((it) => it.id === r || it.originalId === r),
    )
    if (missing.length) {
      problems.push({
        code: 'missing-companion',
        itemId: item.id,
        message: `「${item.name}」缺搭配件，目标套本身不完整`,
      })
    }
    additions.push(makeStep('add', item, item.cost, `穿上「${item.name}」`))
  }

  // 临时让位的件复位：内层先穿回
  const restores: PlanStep[] = sortByLayer(temps, 'inner-first').map((item) =>
    makeStep('add', item, item.cost, `把「${item.name}」穿回原位`, true),
  )

  const sequence = [...removals, ...additions, ...restores]
  sequence.forEach((s, i) => (s.order = i + 1))

  // 锁定件的「取下」只是把空缺摆出来，不参与可行性模拟（它已被单独判为不可行）
  const simErrors = simulate(sequence.filter((s) => !s.item.locked), from.items)
  for (const err of simErrors) problems.push({ code: 'sequence', message: err })

  let feasible = !problems.some((p) =>
    ['locked', 'sequence', 'self-conflict', 'blocked'].includes(p.code),
  )
  const feasibleSequence = sequence.filter((s) => !(s.action === 'remove' && s.item.locked))
  if (feasible && !finalIdsOk(feasibleSequence, from.items, to)) {
    problems.push({ code: 'sequence', message: '动作排完后和目标套对不上，换装无解' })
    feasible = false
  }

  if (tempKept.length && allowTemporary) {
    notes.push(
      `${tempKept.map((k) => `「${k.name}」`).join('、')} 只临时取下，换完会穿回去，目标套里仍保留`,
    )
  }

  const actionDelta = to.items.reduce((sum, it) => sum + (it.viaSub?.actionDelta ?? 0), 0)
  const baseActions = sequence.reduce((sum, s) => sum + s.cost, 0)
  const actions = Math.max(0, baseActions + actionDelta)

  const signature =
    sequence.map(stepKey).join('|') + `#${to.items.map((i) => i.id).join(',')}`

  return {
    from,
    to,
    kept,
    temporary: temps,
    removals,
    additions,
    sequence,
    actions,
    baseActions,
    actionDelta,
    feasible,
    problems,
    notes,
    signature,
  }
}

export function diffLooks(
  from: ResolvedLook,
  to: ResolvedLook,
  extraReasons: Record<string, string[]> = {},
): DiffRow[] {
  const rows: DiffRow[] = []
  const ids = new Set<string>()
  for (const it of from.items) ids.add(it.id)
  for (const it of to.items) ids.add(it.id)
  for (const id of ids) {
    const a = from.items.find((it) => it.id === id)
    const b = to.items.find((it) => it.id === id)
    const reasons: string[] = [...(extraReasons[id] ?? [])]
    if (a && !b) reasons.push('目标套里没有这件')
    if (!a && b) reasons.push('目标套新增这件')
    if (a && b && a.viaSub?.id !== b.viaSub?.id) reasons.push('两边用了不同的替用品')
    const describe = (it: ResolvedLook['items'][number] | undefined): string => {
      if (!it) return '—'
      return it.viaSub ? `${it.name}（替用）` : it.name
    }
    rows.push({
      id,
      label: (b ?? a)!.name,
      left: describe(a),
      right: describe(b),
      changed: !a || !b || a.viaSub?.id !== b.viaSub?.id,
      reasons: reasons.length ? reasons : ['两边一致'],
    })
  }
  return rows
}

/** 演出的连续换装序列：段前→段后、段后→下一段段前。 */
export function buildShowTransitions(show: ShowDef): ShowTransition[] {
  const out: ShowTransition[] = []
  show.segments.forEach((seg, i) => {
    out.push({
      key: `${seg.id}:pre-post`,
      label: `${seg.title} 入场 → 出场`,
      kind: 'within',
      fromSeg: i,
      fromPhase: 'pre',
      toSeg: i,
      toPhase: 'post',
    })
    const next = show.segments[i + 1]
    if (next) {
      out.push({
        key: `${seg.id}:${next.id}`,
        label: `${seg.title} 出场 → ${next.title} 入场`,
        kind: 'between',
        fromSeg: i,
        fromPhase: 'post',
        toSeg: i + 1,
        toPhase: 'pre',
      })
    }
  })
  return out
}

export function resolveSegmentLook(
  show: ShowDef,
  segIndex: number,
  phase: 'pre' | 'post',
  subs: Record<string, string>,
): ResolvedLook {
  const seg = show.segments[segIndex]
  const baseRef = phase === 'pre' ? seg.pre : seg.post
  return resolveLook(show, { items: baseRef.items, subs })
}
