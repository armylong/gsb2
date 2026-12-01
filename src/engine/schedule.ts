// 温程调度引擎：把「填写口径 + 锚点」编译成带实际钟面的时间轴，
// 并产出冲突、游标读数、插入拆分与删除衔接候选。纯函数，便于撤销/预览。

import type {
  CompiledPlan,
  CompiledSegment,
  Conflict,
  CursorReadout,
  Plan,
  ReconnectCandidate,
  Segment,
  TrackItem,
  WaitItem,
} from '../types'
import { formatClock, formatDuration, uid } from '../lib/clock'
import { cloneJson } from '../lib/clone'

export function clonePlan(p: Plan): Plan {
  return cloneJson(p)
}

export function cloneSegments(segs: Segment[]): Segment[] {
  return cloneJson(segs)
}

/**
 * 计算某段在「已知入口温度 tempIn」下的实际时长与带符号速率。
 * 返回的 duration 可能为 0（温差为 0 且按速率填写等）。
 */
export function deriveTiming(seg: Segment, tempIn: number): {
  duration: number
  signedRate: number
  delta: number
} {
  const delta = seg.targetTemp - tempIn
  if (seg.kind === 'hold') {
    const duration = Math.max(0, Number.isFinite(seg.minutes) ? seg.minutes : 0)
    // 保温段曲线水平画在目标温度；速率按 0 计。
    return { duration, signedRate: 0, delta }
  }
  if (seg.timingMode === 'duration') {
    const duration = Math.max(0, Number.isFinite(seg.minutes) ? seg.minutes : 0)
    return { duration, signedRate: duration > 0 ? delta / duration : 0, delta }
  }
  const r = Math.max(0, Number.isFinite(seg.rate) ? seg.rate : 0)
  const duration = r > 0 && Math.abs(delta) > 1e-9 ? Math.abs(delta) / r : 0
  return { duration, signedRate: r * Math.sign(delta || 1), delta }
}

/** 单段填写口径的人类可读说明（导出与表格提示共用）。 */
export function basisText(seg: Segment, tempIn: number): string {
  const { duration, delta } = deriveTiming(seg, tempIn)
  if (seg.kind === 'hold') {
    return `保温时长按目标时间填写 ${seg.minutes} 分钟，停在 ${seg.targetTemp}℃`
  }
  const dir = seg.kind === 'heat' ? '升温' : '降温'
  if (seg.timingMode === 'duration') {
    return `${dir}按目标时间填写 ${seg.minutes} 分钟（温差 ${Math.round(Math.abs(delta))}℃，实际 ${Math.abs(delta / Math.max(duration, 1e-9)).toFixed(2)} ℃/分）`
  }
  return `${dir}按每分钟变化量填写 ${seg.rate} ℃/分（温差 ${Math.round(Math.abs(delta))}℃，实际 ${duration.toFixed(1)} 分钟）`
}

/** 锚点口径说明。 */
export function anchorText(seg: Segment): string {
  if (seg.anchorMode === 'clock') return `固定钟面 ${formatClock(seg.clockMin)} 开始`
  return '跟上一段完成后开始'
}

/**
 * 编译一份计划。
 * 规则：
 * - 相对锚点段：t0 = 上一轨迹项结束时刻；
 * - 钟面锚点段：若链式前段在锚点前完成，插入 wait 区间把起点钉在钟面；
 *   若前段越过锚点，则该段按链式实际时刻开始并登记 clock-overrun 冲突，
 *   锚点位置仍保留在 atElapsed 供画标记线；
 * - 温度沿段内线性（保温水平于目标温度）；保温目标与入口温度不一致时登记 temp-break。
 */
export function compilePlan(plan: Plan): CompiledPlan {
  const items: TrackItem[] = []
  const segments: CompiledSegment[] = []
  const conflicts: Conflict[] = []
  let cursor = 0
  let temp = plan.startTemp
  let coolingStartElapsed: number | null = null

  plan.segments.forEach((seg, index) => {
    const tempIn = temp
    const { duration, signedRate, delta } = deriveTiming(seg, tempIn)
    const issues: Conflict[] = []

    const pushConflict = (c: Omit<Conflict, 'id' | 'segmentId'>) => {
      const full: Conflict = { id: uid('cf'), segmentId: seg.id, ...c }
      issues.push(full)
      conflicts.push(full)
    }

    if (duration <= 1e-9 && seg.kind !== 'hold') {
      pushConflict({
        kind: 'zero-duration',
        severity: 'error',
        message:
          seg.timingMode === 'rate'
            ? `按速率 ${seg.rate}℃/分 填写，但目标温度与入口温度相同（温差 0），本段时长为 0`
            : '本段时长为 0 分钟，无法构成有效段',
      })
    }

    if (seg.kind !== 'hold' && Math.abs(delta) > 0.01) {
      const expectedSign = seg.kind === 'heat' ? 1 : -1
      if (Math.sign(delta) !== expectedSign) {
        pushConflict({
          kind: 'direction',
          severity: 'warning',
          message: `段类型是「${seg.kind === 'heat' ? '升温' : '降温'}」，但目标温度 ${seg.targetTemp}℃ 在入口 ${Math.round(tempIn)}℃ 的${seg.kind === 'heat' ? '下方' : '上方'}，曲线会按实际温差绘制`,
        })
      }
    }

    if (seg.kind === 'hold' && Math.abs(seg.targetTemp - tempIn) > 0.01) {
      pushConflict({
        kind: 'temp-break',
        severity: 'error',
        message: `保温设定 ${seg.targetTemp}℃ 与前段终点 ${Math.round(tempIn)}℃ 对不上，曲线在接缝处出现温度跳变`,
      })
    }

    let t0 = cursor
    let anchorElapsed: number | undefined

    if (seg.anchorMode === 'clock') {
      anchorElapsed = seg.clockMin - plan.startClockMin
      if (anchorElapsed < -0.01) {
        pushConflict({
          kind: 'bad-clock',
          severity: 'error',
          atElapsed: 0,
          expectedClockMin: seg.clockMin,
          message: `固定钟面 ${formatClock(seg.clockMin)} 早于计划起点 ${formatClock(plan.startClockMin)}`,
        })
        t0 = cursor
      } else if (cursor <= anchorElapsed + 1e-9) {
        // 钟面未到：用等待区间吸收余量，段准点开始。
        if (anchorElapsed - cursor > 0.01) {
          const wait: WaitItem = {
            type: 'wait',
            id: `wait_${seg.id}`,
            t0: cursor,
            t1: anchorElapsed,
            temp,
            clockMin: seg.clockMin,
          }
          items.push(wait)
        }
        t0 = anchorElapsed
      } else {
        // 前段已经越过固定时刻：冲突，段按链式实际时刻启动。
        const late = cursor - anchorElapsed
        pushConflict({
          kind: 'clock-overrun',
          severity: 'error',
          atElapsed: anchorElapsed,
          expectedClockMin: seg.clockMin,
          actualStartClockMin: plan.startClockMin + cursor,
          lateMin: late,
          message: `本段要求 ${formatClock(seg.clockMin)} 准点开始，但前段到 ${formatClock(
            plan.startClockMin + cursor,
          )} 才结束，已越过固定时刻 ${formatDuration(late)}`,
        })
        t0 = cursor
      }
    }

    const t1 = t0 + duration
    const cs: CompiledSegment = {
      type: 'segment',
      seg,
      index,
      t0,
      t1,
      clock0: plan.startClockMin + t0,
      clock1: plan.startClockMin + t1,
      tempIn,
      tempOut: seg.targetTemp,
      duration,
      effectiveRate: signedRate,
      anchorElapsed,
      issues,
    }
    segments.push(cs)
    items.push(cs)

    if (seg.kind === 'cool' && coolingStartElapsed === null) coolingStartElapsed = t0
    cursor = t1
    // 链式温度跟随该段声明的终点（保温不匹配时，跳变显式留在边界上）。
    temp = seg.targetTemp
  })

  return {
    plan,
    items,
    segments,
    totalMin: cursor,
    endClockMin: plan.startClockMin + cursor,
    coolingStartElapsed,
    conflicts,
    valid: !conflicts.some((c) => c.severity === 'error'),
  }
}

/** 对照对齐锚点在「经过时间」坐标中的偏移；无降温段时返回 null。 */
export function alignmentOffset(compiled: CompiledPlan, mode: 'start' | 'cooling'): number | null {
  if (mode === 'start') return 0
  return compiled.coolingStartElapsed
}

/** 读取某经过时刻的游标读数（t 为相对计划起点的分钟）。 */
export function lookupAt(compiled: CompiledPlan, t: number): CursorReadout {
  if (!Number.isFinite(t)) {
    return { t, temp: NaN, clockMin: NaN, item: null, segment: null, progress: 0 }
  }
  for (const item of compiled.items) {
    if (t >= item.t0 - 1e-9 && t <= item.t1 + 1e-9) {
      if (item.type === 'wait') {
        return {
          t,
          temp: item.temp,
          clockMin: compiled.plan.startClockMin + t,
          item,
          segment: null,
          progress: item.t1 > item.t0 ? (t - item.t0) / (item.t1 - item.t0) : 0,
        }
      }
      const cs = item
      const p = cs.duration > 1e-9 ? Math.min(1, Math.max(0, (t - cs.t0) / cs.duration)) : 0
      const temp =
        cs.seg.kind === 'hold'
          ? cs.seg.targetTemp
          : cs.tempIn + (cs.tempOut - cs.tempIn) * p
      return {
        t,
        temp,
        clockMin: compiled.plan.startClockMin + t,
        item: cs,
        segment: cs,
        progress: p,
      }
    }
  }
  // 落在区间外
  const last = compiled.items[compiled.items.length - 1]
  return {
    t,
    temp: last && last.type !== 'wait' ? last.tempOut : compiled.plan.startTemp,
    clockMin: compiled.plan.startClockMin + t,
    item: null,
    segment: null,
    progress: 0,
  }
}

/**
 * 在某段中间插入一个保温段，并把原段精确拆成前后两段，
 * 接缝温度 = 插入时刻的实际温度，保证曲线严丝合缝。
 *
 * position 两种口径：
 * - { by: 'time', minutes }：距原段起点的分钟（0 < minutes < 原时长）；
 * - { by: 'temp', temp }：到达该温度的位置（按原段线性温度反解时间）。
 */
export function insertHoldIntoSegment(
  plan: Plan,
  segmentId: string,
  position: { by: 'time'; minutes: number } | { by: 'temp'; temp: number },
  holdMinutes: number,
  holdLabel = '插入保温',
): Plan {
  const next = clonePlan(plan)
  const idx = next.segments.findIndex((s) => s.id === segmentId)
  if (idx < 0) return next
  const orig = next.segments[idx]
  const compiled = compilePlan(plan)
  const cs = compiled.segments[idx]
  const tempA = cs.tempIn
  const tempB = orig.targetTemp
  const d = cs.duration > 0 ? cs.duration : 1
  const span = tempB - tempA

  let p: number // 0..1 位置比例
  if (position.by === 'time') {
    p = Math.min(0.999, Math.max(0.001, position.minutes / d))
  } else {
    p = Math.abs(span) > 1e-9 ? (position.temp - tempA) / span : 0.5
    p = Math.min(0.999, Math.max(0.001, p))
  }
  const tStar = tempA + span * p
  const d1 = d * p
  const d2 = d * (1 - p)

  const makePiece = (piece: 'first' | 'second', target: number, dur: number, keepId = false): Segment => {
    const kind = orig.kind === 'hold' ? 'hold' : orig.kind
    // 保留原段的填写口径：duration 模式按时间拆分；rate 模式沿用同一速率。
    // 首段保留原 id，方便撤销/影响对比按同一段追踪。
    const id = keepId ? orig.id : uid('seg')
    if (orig.timingMode === 'rate' && orig.kind !== 'hold') {
      return {
        ...orig,
        id,
        label: orig.label ? `${orig.label}·${piece === 'first' ? '前段' : '后段'}` : '',
        targetTemp: Math.round(target * 10) / 10,
        timingMode: 'rate',
        rate: orig.rate,
        minutes: Math.round(dur * 10) / 10,
        anchorMode: 'relative',
        clockMin: 0,
      }
    }
    return {
      ...orig,
      id,
      label: orig.label ? `${orig.label}·${piece === 'first' ? '前段' : '后段'}` : '',
      targetTemp: Math.round(target * 10) / 10,
      timingMode: 'duration',
      minutes: Math.max(0.1, Math.round(dur * 10) / 10),
      rate: orig.rate,
      anchorMode: 'relative',
      clockMin: 0,
    }
  }

  const first = makePiece('first', tStar, d1, true)
  const hold: Segment = {
    id: uid('seg'),
    label: holdLabel,
    kind: 'hold',
    targetTemp: Math.round(tStar * 10) / 10,
    timingMode: 'duration',
    minutes: Math.max(0.5, holdMinutes),
    rate: 0,
    anchorMode: 'relative',
    clockMin: 0,
  }
  const second = makePiece('second', tempB, d2)

  next.segments.splice(idx, 1, first, hold, second)
  return next
}

/** 删除段后的「衔接预览」候选方案（中段删除时使用）。 */
export function buildDeleteCandidates(plan: Plan, index: number): ReconnectCandidate[] {
  const origCompiled = compilePlan(plan)
  const removed = plan.segments[index]
  const nextSeg = plan.segments[index + 1]
  const prevEndTemp = index === 0 ? plan.startTemp : plan.segments[index - 1].targetTemp
  const beforeNext = origCompiled.segments[index + 1]
  const nextEffRate = Math.abs(beforeNext?.effectiveRate ?? 0)
  const nextEffDuration = beforeNext?.duration ?? nextSeg.minutes

  const base = clonePlan(plan)
  base.segments.splice(index, 1)

  const candidates: ReconnectCandidate[] = []

  const summarize = (key: string, title: string, description: string, mutationNote: string, candPlan: Plan): ReconnectCandidate => {
    const compiled = compilePlan(candPlan)
    // 与原计划按段 id 比较下游实际开始钟面偏移
    const origById = new Map(origCompiled.segments.map((s) => [s.seg.id, s]))
    let maxShift = 0
    for (const cs of compiled.segments) {
      const old = origById.get(cs.seg.id)
      if (old) maxShift = Math.max(maxShift, Math.abs(cs.clock0 - old.clock0))
    }
    return {
      key,
      title,
      description,
      plan: candPlan,
      compiled,
      maxDownstreamShift: Math.round(maxShift * 10) / 10,
      hasConflict: !compiled.valid,
      mutationNote,
    }
  }

  // 方案一：直接删除，后段完全保留原填写数据（引擎按新入口温度重算）。
  {
    const p = clonePlan(base)
    candidates.push(
      summarize(
        'direct',
        '方案一 · 直接顺接',
        `删掉第 ${index + 1} 段后不动后段：它的目标温度 ${nextSeg.targetTemp}℃ 与填写口径原样保留，曲线从接缝温度 ${Math.round(prevEndTemp)}℃ 直接连到 ${nextSeg.targetTemp}℃。`,
        '仅删除目标段，其余数据不变',
        p,
      ),
    )
  }

  // 方案二：保后段速率（把后段改成速率口径，沿用删除前的实际速率）。
  {
    const p = clonePlan(base)
    const ns = p.segments[index] // 删除后，原 index+1 段落到 index
    if (ns) {
      if (ns.kind === 'hold') {
        // 保温段没有速率概念：把保温温度对齐到接缝温度。
        ns.targetTemp = Math.round(prevEndTemp * 10) / 10
      } else {
        ns.timingMode = 'rate'
        ns.rate = Math.round(Math.max(nextEffRate, 0.1) * 100) / 100
      }
    }
    candidates.push(
      summarize(
        'keep-rate',
        '方案二 · 保住后段变化速率',
        nextSeg.kind === 'hold'
          ? `后段是保温：把保温设定对齐到接缝温度 ${Math.round(prevEndTemp)}℃，保温时长不变，接缝处温度完全连续。`
          : `让后段沿用删除前的实际速率 ${nextEffRate.toFixed(2)} ℃/分；新温差决定新时长，斜率与原来一致，宽度会变。`,
        `后段改为按速率 ${nextEffRate.toFixed(2)}℃/分填写`,
        p,
      ),
    )
  }

  // 方案三：合并时长（把被删段的实际时长并进后段，保住整块时间轴与下游钟面）。
  {
    const p = clonePlan(base)
    const ns = p.segments[index]
    const removedDuration = origCompiled.segments[index]?.duration ?? removed.minutes
    if (ns) {
      ns.timingMode = 'duration'
      const merged = Math.max(0.5, (ns.minutes ?? nextEffDuration) + removedDuration)
      ns.minutes = Math.round(merged * 10) / 10
      if (ns.kind === 'hold') {
        ns.targetTemp = Math.round(prevEndTemp * 10) / 10
      }
    }
    candidates.push(
      summarize(
        'merge-time',
        '方案三 · 合并两段时长',
        `把被删段的 ${formatDuration(removedDuration)} 并入后段（合计 ${formatDuration(
          (p.segments[index]?.minutes ?? 0),
        )}）：接缝到后段终点的总耗时与原来两块之和相同，因此下游相对段与固定锚点的钟面基本不动。`,
        `后段改为按时长填写，时长 = 原后段时长 + 被删段时长`,
        p,
      ),
    )
  }

  return candidates
}

export interface ImpactRow {
  segmentId: string
  index: number
  label: string
  kind: Segment['kind']
  prevClock0: number | null
  nextClock0: number | null
  clockShiftMin: number
  prevDuration: number
  nextDuration: number
  durationDelta: number
  prevTempIn: number
  nextTempIn: number
  anchorMode: Segment['anchorMode']
  conflictChanged: boolean
}

/** 对比两份计划（通常是撤销/编辑前后），按段 id 产出时间轴影响行。 */
export function diffPlans(prev: Plan, next: Plan): ImpactRow[] {
  const pc = compilePlan(prev)
  const nc = compilePlan(next)
  const prevById = new Map(pc.segments.map((s) => [s.seg.id, s]))
  const rows: ImpactRow[] = []
  nc.segments.forEach((cs, i) => {
    const old = prevById.get(cs.seg.id)
    if (!old) return
    rows.push({
      segmentId: cs.seg.id,
      index: i,
      label: cs.seg.label || segmentKindName(cs.seg.kind),
      kind: cs.seg.kind,
      prevClock0: old.clock0,
      nextClock0: cs.clock0,
      clockShiftMin: Math.round((cs.clock0 - old.clock0) * 10) / 10,
      prevDuration: Math.round(old.duration * 10) / 10,
      nextDuration: Math.round(cs.duration * 10) / 10,
      durationDelta: Math.round((cs.duration - old.duration) * 10) / 10,
      prevTempIn: Math.round(old.tempIn),
      nextTempIn: Math.round(cs.tempIn),
      anchorMode: cs.seg.anchorMode,
      conflictChanged: old.issues.length !== cs.issues.length,
    })
  })
  return rows
}

export function segmentKindName(k: Segment['kind']): string {
  return k === 'heat' ? '升温' : k === 'hold' ? '保温' : '降温'
}

/** 一条面向课堂的「这次改动为什么会这样」总结。 */
export function explainImpact(rows: ImpactRow[], editedId?: string | null): string[] {
  const notes: string[] = []
  const edited = rows.find((r) => r.segmentId === editedId) ?? rows.slice(0, 1)[0]
  if (!edited) return notes

  if (Math.abs(edited.durationDelta) > 0.05) {
    notes.push(
      `被改的「${edited.label}」本段时长 ${edited.durationDelta > 0 ? '增加' : '减少'}了 ${formatDuration(
        Math.abs(edited.durationDelta),
      )}——这一段在曲线上的宽度本身变了。`,
    )
  }

  const shiftedDownstream = rows.filter(
    (r) => r.segmentId !== edited.segmentId && Math.abs(r.clockShiftMin) > 0.05,
  )
  const pinned = shiftedDownstream.filter((r) => r.anchorMode === 'clock' && Math.abs(r.clockShiftMin) <= 0.05)
  const pushed = shiftedDownstream.filter((r) => r.anchorMode === 'relative' && Math.abs(r.clockShiftMin) > 0.05)
  const clockMoved = shiftedDownstream.filter((r) => r.anchorMode === 'clock' && Math.abs(r.clockShiftMin) > 0.05)

  if (pushed.length > 0) {
    // 取位移绝对值最大的一行，用其符号判断整体是推迟还是提前。
    const farthest = pushed.reduce((a, b) => (Math.abs(b.clockShiftMin) > Math.abs(a.clockShiftMin) ? b : a))
    const direction = farthest.clockShiftMin > 0 ? '推迟' : '提前'
    notes.push(
      `它后面的 ${pushed.length} 个相对衔接段没有自己的钟面锚点，只能跟着顺延，最远整体${direction} ${formatDuration(
        Math.abs(farthest.clockShiftMin),
      )}：这就是「改一段，后面整体${direction}」。`,
    )
  }
  if (pinned.length > 0) {
    notes.push(
      `后面的钟面固定段（${pinned.map((r) => r.label).join('、')}）仍钉在原钟面：改动被锚点前的等待余量吸收，钟面时刻不变，视觉上通常只有被改的那一段变长/变短。`,
    )
  }
  if (clockMoved.length > 0) {
    notes.push(
      `固定钟面段「${clockMoved.map((r) => r.label).join('、')}」的实际开始钟面也移动了，说明前段已经越过锚点、发生冲突，需要缩短前段或移动钟面。`,
    )
  }
  if (notes.length === 0) {
    notes.push('本次改动没有引起下游实际钟面变化（可能只改了不参与时间计算的字段，或变化被等待余量完全吸收）。')
  }
  return notes
}
