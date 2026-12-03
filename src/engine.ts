import type {
  ClassRules,
  EventInterval,
  EventKind,
  Frame,
  GripState,
  Lane,
  Observation,
  Side,
  SideClaim,
  Verdict,
  ZoneRelation,
} from './types'

// ─────────────── 棒与区域边线的关系 ───────────────

export function relationOf(f: Frame, zoneStart: number, zoneEnd: number, strict: boolean): ZoneRelation {
  const { batonBack: b, batonFront: p } = f
  if (p < zoneStart) return 'before'
  if (b < zoneStart && p >= zoneStart) return 'entering'
  if (b >= zoneEnd) return 'after'
  if (b < zoneEnd && p >= zoneEnd) {
    // 棒身跨出口线：严格口径判压线，宽松口径（任一部分在线内即可）按区内处理
    return strict ? 'straddling-exit' : 'inside'
  }
  return 'inside'
}

export const RELATION_TEXT: Record<ZoneRelation, string> = {
  before: '整体在入口线之前',
  entering: '棒身跨入口线（部分入区）',
  inside: '整体在交接区内',
  'straddling-exit': '棒身跨出口线（压线）',
  after: '整体在出口线之后',
}

// ─────────────── 事件的帧间不确定区间 ───────────────

interface RawTransition {
  kind: EventKind
  /** 变化前一帧（事件不可能早于该帧之后） */
  prev: number
  /** 变化后第一帧（事件不可能晚于该帧） */
  next: number
}

function findTransitions(frames: Frame[]): RawTransition[] {
  const out: RawTransition[] = []
  const seen = new Set<EventKind>()
  let dropped = false
  const push = (kind: EventKind, prev: number, next: number) => {
    if (seen.has(kind)) return
    seen.add(kind)
    out.push({ kind, prev, next })
  }
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1]!
    const b = frames[i]!
    if (a.grip === 'incoming' && (b.grip === 'joint' || b.grip === 'outgoing')) {
      push('firstTouch', a.index, b.index)
    }
    if (a.grip !== 'joint' && b.grip === 'joint') push('jointHold', a.index, b.index)
    if (
      (a.grip === 'joint' || a.grip === 'incoming') &&
      (b.grip === 'outgoing' || b.grip === 'loose')
    ) {
      push('fullRelease', a.index, b.index)
    }
    if (!dropped && b.dropped) {
      dropped = true
      push('drop', a.index, b.index)
    }
  }
  return out
}

/** 应用人工观察，收窄事件区间；返回与画面事实冲突、无法采纳的观察 id */
export function deriveEvents(
  lane: Lane,
  attemptId: string,
  observations: Observation[],
  rules: ClassRules,
): { events: EventInterval[]; rejectedObs: string[] } {
  const attempt = lane.attempts.find((a) => a.id === attemptId)!
  const [lo, hi] = attempt.frameRange
  const transitions = findTransitions(lane.frames).filter(
    (tr) => tr.next >= lo && tr.next <= hi,
  )
  const rejected: string[] = []

  const events = transitions.map<EventInterval>((tr) => {
    // 采样只能定位到“变化发生在 prev 帧与 next 帧之间”：
    // 若 prev 帧已处于事件后状态则可钉到 next 单点；否则两帧都纳入可能区间。
    const prevFrame = lane.frames[tr.prev]!
    let earliest: number
    let latest = tr.next
    if (tr.kind === 'drop' || prevFrame.grip === 'outgoing' || prevFrame.grip === 'loose') {
      earliest = tr.next
    } else {
      earliest = tr.prev
    }
    let pinnedFrame: number | undefined

    for (const o of observations.filter((x) => x.event === tr.kind)) {
      if (o.mode === 'pin') {
        // 合法钉定帧：变化前后的两帧（事件就发生在这两帧之间）
        if (o.frameIndex < tr.prev || o.frameIndex > tr.next) {
          rejected.push(o.id)
          continue
        }
        pinnedFrame = o.frameIndex
        earliest = o.frameIndex
        latest = o.frameIndex
      } else if (o.mode === 'bracket' && o.bracketEnd !== undefined) {
        const a = Math.min(o.frameIndex, o.bracketEnd)
        const b = Math.max(o.frameIndex, o.bracketEnd)
        // 观察区间必须和画面推出的 [prev, next] 帧窗口有交集，否则矛盾
        if (b < tr.prev || a > tr.next) {
          rejected.push(o.id)
          continue
        }
        earliest = Math.min(earliest, Math.max(a, tr.prev))
        latest = Math.max(latest, Math.min(b, tr.next))
        if (earliest > latest) rejected.push(o.id)
      }
    }

    const relations = []
    for (let fi = earliest; fi <= latest; fi++) {
      const fr = lane.frames[fi]!
      relations.push({
        frameIndex: fi,
        relation: relationOf(fr, lane.zone.start, lane.zone.end, rules.strictLine),
      })
    }
    return { kind: tr.kind, earliest, latest, pinnedFrame, relations }
  })

  return { events, rejectedObs: [...new Set(rejected)] }
}

// ─────────────── 判定结论 ───────────────

export function deriveVerdict(
  lane: Lane,
  attemptId: string,
  events: EventInterval[],
  rules: ClassRules,
): Verdict {
  const attempt = lane.attempts.find((a) => a.id === attemptId)!
  const [, hi] = attempt.frameRange
  const drop = events.find((e) => e.kind === 'drop')
  const firstTouch = events.find((e) => e.kind === 'firstTouch')
  const release = events.find((e) => e.kind === 'fullRelease')
  const lastFrame = lane.frames[hi]!

  // 掉棒优先：本次尝试中断
  if (drop) {
    if (rules.allowRetryAfterDrop) {
      return {
        attemptId,
        status: 'dropped',
        label: '掉棒 · 本次中断，允许重交',
        reason: `棒在第 ${drop.earliest + 1} 帧之前落地（${RELATION_TEXT[drop.relations[0]!.relation]}）。规则允许拾棒后在区内重交，本次尝试不计成功也不判犯规。`,
      }
    }
    return {
      attemptId,
      status: 'foul',
      label: '掉棒 · 判犯规',
      reason: '规则不允许掉棒后重交，棒落地即判犯规。',
    }
  }

  const deciding = rules.requireFullRelease ? release : firstTouch
  if (!deciding) {
    return {
      attemptId,
      status: 'pending',
      label: '证据不足 · 待补观察',
      reason: '画面中找不到决定“交棒完成”的关键事件，需要补一条人工观察。',
    }
  }

  // 判定事件每一可能帧的压线关系
  const bad = deciding.relations.filter(
    (r) => r.relation === 'after' || (rules.strictLine && r.relation === 'straddling-exit'),
  )
  const allBad = bad.length === deciding.relations.length
  const someBad = bad.length > 0

  const eventName = rules.requireFullRelease ? '交棒人完全松开' : '接棒人首次接触'
  const span =
    deciding.earliest === deciding.latest
      ? `第 ${deciding.earliest + 1} 帧`
      : `第 ${deciding.earliest + 1}–${deciding.latest + 1} 帧之间（帧间不确定）`

  if (allBad) {
    return {
      attemptId,
      status: 'foul',
      label: '犯规 · 区外完成交接',
      reason: `${eventName}发生在${span}，此时棒${RELATION_TEXT[bad[0]!.relation]}，违反“交接须在区内完成”的课堂规则。`,
    }
  }
  if (someBad) {
    return {
      attemptId,
      status: 'pending',
      label: '压线存疑 · 结论取决于帧间事实',
      reason: `${eventName}的帧间区间里，既有“区内”也有“压线/区外”的可能帧，现有画面无法唯一判定，补一条人工观察即可定案。`,
    }
  }
  // 末尾仍未形成接棒人单持（例如只接触未接住但没落地）
  if (rules.requireFullRelease && lastFrame.grip !== 'outgoing' && !drop) {
    return {
      attemptId,
      status: 'pending',
      label: '未完成 · 接棒人尚未单持',
      reason: '到最后一帧接棒人仍未独自持棒，不能认定交接完成。',
    }
  }
  return {
    attemptId,
    status: 'valid',
    label: '有效交接 · 区内完成',
    reason: `${eventName}发生在${span}，棒整体处于交接区内，三个关键动作顺序完整，判定有效。`,
  }
}

// ─────────────── 两侧主张与冲突 ───────────────

const GRIP_TEXT: Record<GripState, string> = {
  incoming: '交棒人独自持棒',
  joint: '两人共同持棒',
  outgoing: '接棒人独自持棒',
  loose: '棒已离手',
}

export function claimsAt(lane: Lane, frameIndex: number): SideClaim[] {
  const f = lane.frames[frameIndex]!
  return (['inner', 'outer'] as Side[]).map((side) => {
    const visible = f.visibility[side]
    if (!visible) {
      return {
        side,
        frameIndex,
        visible: false,
        grip: null,
        claim: '该侧视线被挡，本帧看不到棒与手',
      }
    }
    return {
      side,
      frameIndex,
      visible: true,
      grip: f.grip,
      claim: `看到：${GRIP_TEXT[f.grip]}`,
    }
  })
}

export interface Conflict {
  id: string
  /** 主张分歧被暴露的帧 */
  frameIndex: number
  innerClaim: SideClaim
  outerClaim: SideClaim
  /** 一句话说明分歧点 */
  summary: string
}

export function findConflicts(lane: Lane): Conflict[] {
  const out: Conflict[] = []

  for (let i = 0; i < lane.frames.length; i++) {
    const claims = claimsAt(lane, i)
    const ic = claims[0]!
    const oc = claims[1]!
    // 同帧：一侧看见已交上（接棒人单持），另一侧被挡或仍看见共同持棒
    if (oc.grip === 'outgoing' && (ic.grip === 'joint' || !ic.visible)) {
      out.push({
        id: `${lane.id}-c${i}`,
        frameIndex: i,
        innerClaim: ic,
        outerClaim: oc,
        summary:
          ic.visible === false
            ? `第 ${i + 1} 帧：外侧看见“接棒人独自持棒（已交上）”，内侧被挡无画面——内侧只能沿用上一帧“共同持棒”的印象。`
            : `第 ${i + 1} 帧：外侧看见“接棒人独自持棒（已交上）”，内侧只看见“两人共同持棒”。`,
      })
    }
    // 反向：内侧看见而外侧被挡（样例中预留）
    if (ic.grip === 'outgoing' && (oc.grip === 'joint' || !oc.visible)) {
      out.push({
        id: `${lane.id}-c${i}-r`,
        frameIndex: i,
        innerClaim: ic,
        outerClaim: oc,
        summary: `第 ${i + 1} 帧：内侧看见“接棒人独自持棒”，外侧${oc.visible ? '只看见“共同持棒”' : '视线被挡'}。`,
      })
    }
  }
  return out
}

/** 被挡帧区间（供画面做遮挡条与文字说明） */
export function blockedRanges(lane: Lane, side: Side): [number, number][] {
  const ranges: [number, number][] = []
  let start = -1
  lane.frames.forEach((f, i) => {
    if (!f.visibility[side]) {
      if (start === -1) start = i
    } else if (start !== -1) {
      ranges.push([start, i - 1])
      start = -1
    }
  })
  if (start !== -1) ranges.push([start, lane.frames.length - 1])
  return ranges
}
