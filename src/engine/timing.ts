/**
 * 计时复核引擎（纯函数，不依赖 Vue）：
 *  - 原始信号 / 补登信号统一为 SignalView
 *  - 挨得很近的信号聚类为“同一触板簇”（疑似重复）
 *  - 检查点与触板簇做有序对位（DP），人工锚定优先
 *  - 候选选择的下游级联预览
 *  - 补登时间合法性校验
 */
import type {
  ChoicePreview,
  CascadeChange,
  CheckpointDef,
  LaneResolution,
  Patch,
  RaceDef,
  RawSignal,
  ReviewData,
  ResolvedSlot,
  SignalCluster,
  SignalView,
  SupplementValidation,
} from '../types'

/** 秒 -> m:ss.mmm（如 57.12 -> 0:57.120；125.4 -> 2:05.400；负数带负号） */
export function fmtTime(t: number | null | undefined): string {
  if (t === null || t === undefined || !Number.isFinite(t)) return '—'
  const sign = t < 0 ? '-' : ''
  const ms = Math.round(Math.abs(t) * 1000)
  const minutes = Math.floor(ms / 60000)
  const seconds = Math.floor((ms % 60000) / 1000)
  const millis = ms % 1000
  return `${sign}${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`
}

/** 分段用时格式化：28.36 -> 28.360s */
export function fmtSec(t: number | null | undefined): string {
  if (t === null || t === undefined || !Number.isFinite(t)) return '—'
  return `${t.toFixed(3)}s`
}

/** 带正负号的差值，如 +0.120s / -1.760s */
export function fmtDelta(t: number): string {
  const sign = t >= 0 ? '+' : '-'
  return `${sign}${Math.abs(t).toFixed(3)}s`
}

/** 原始信号的当前有效泳道（改派覆盖优先，否则硬件原报泳道） */
export function effectiveLane(raw: RawSignal, data: ReviewData): number {
  return data.laneOverrides[raw.id] ?? raw.rawLane
}

/** 组装一场比赛的全部信号视图（原始 + 补登，泳道取复核后的有效值） */
export function buildSignalViews(race: RaceDef, rawSignals: RawSignal[], data: ReviewData): SignalView[] {
  const views: SignalView[] = rawSignals
    .filter((r) => r.raceId === race.id)
    .map((r) => ({
      id: r.id,
      raceId: r.raceId,
      lane: effectiveLane(r, data),
      t: r.t,
      seq: r.seq,
      origin: 'raw' as const,
      raw: r,
    }))
  for (const s of data.supplements) {
    if (s.raceId !== race.id) continue
    views.push({
      id: s.id,
      raceId: s.raceId,
      lane: s.lane,
      t: s.t,
      // 补登没有接收序号，排在同时间信号之后
      seq: 1_000_000 + views.length,
      origin: 'manual',
      supplement: s,
    })
  }
  return views
}

/**
 * 按比赛时间把信号切成触板簇：相邻信号时间差 <= dupWindowSec 即并入同一簇
 * （单链聚类，用于识别假触板抖出的双信号）。
 */
export function clusterSignals(signals: SignalView[], windowSec: number): SignalCluster[] {
  const sorted = [...signals].sort((a, b) => a.t - b.t || a.seq - b.seq || a.id.localeCompare(b.id))
  const clusters: SignalCluster[] = []
  for (const s of sorted) {
    const last = clusters[clusters.length - 1]
    if (last && s.t - last.lastT <= windowSec + 1e-9) {
      last.signals.push(s)
      last.lastT = s.t
      last.t = adoptedDefault(last).t
      last.duplicate = last.signals.length > 1
    } else {
      clusters.push({
        key: `cluster-${clusters.length + 1}`,
        signals: [s],
        t: s.t,
        firstT: s.t,
        lastT: s.t,
        duplicate: false,
      })
    }
  }
  for (const c of clusters) {
    c.signals.sort((a, b) => a.t - b.t || a.seq - b.seq || a.id.localeCompare(b.id))
    c.t = adoptedDefault(c).t
    c.duplicate = c.signals.length > 1
  }
  return clusters
}

/** 簇内默认采用最早比赛时间的信号（抖动双信号的常见主信号） */
export function adoptedDefault(cluster: SignalCluster): SignalView {
  return cluster.signals[0]
}

const MISSING_SLOT_COST = 120
const EXTRA_CLUSTER_COST = 45
const PACE_WEIGHT = 0.6
const SEG_WEIGHT = 0.35
const DIAG_WEIGHT = 0.02
const IMPLAUSIBLE_PENALTY = 60
const EPS = 0.0005

interface ResolveOptions {
  /** 级联预览用的临时锚定（不落库） */
  extraPin?: { checkpointId: string; signalId: string } | null
}

/**
 * 解析单条泳道的对位结果。
 * 对位模型：检查点序列与触板簇都是有序序列，用 DP 求单调匹配，
 * 代价 = 与名义节奏的时间偏差 + 对角倾向；漏掉节点/多出簇各有惩罚。
 * 人工 pin（含预览 pin）是硬约束：被锚定的节点必须使用指定信号所在簇。
 */
export function resolveLane(
  race: RaceDef,
  lane: number,
  allViews: SignalView[],
  data: ReviewData,
  opts: ResolveOptions = {},
): LaneResolution {
  const laneViews = allViews
    .filter((v) => v.lane === lane && !data.excluded[v.id])
    .sort((a, b) => a.t - b.t || a.seq - b.seq || a.id.localeCompare(b.id))

  const clusters = clusterSignals(laneViews, race.dupWindowSec)
  const checkpoints = race.checkpoints
  const n = checkpoints.length
  const m = clusters.length

  // 收集本道人工锚定：slotIndex -> signalId
  const pinSignalBySlot = new Map<number, string>()
  for (const [key, sid] of Object.entries(data.pins)) {
    const sep = key.indexOf(':')
    const lanePart = key.slice(0, sep)
    const cpId = key.slice(sep + 1)
    if (Number(lanePart) !== lane) continue
    const si = checkpoints.findIndex((c) => c.id === cpId)
    if (si < 0) continue
    if (!laneViews.some((v) => v.id === sid)) continue
    pinSignalBySlot.set(si, sid)
  }
  if (opts.extraPin) {
    const si = checkpoints.findIndex((c) => c.id === opts.extraPin!.checkpointId)
    if (si >= 0 && laneViews.some((v) => v.id === opts.extraPin!.signalId)) {
      pinSignalBySlot.set(si, opts.extraPin.signalId)
    }
  }

  const clusterIndexBySignal = new Map<string, number>()
  clusters.forEach((c, ci) => c.signals.forEach((s) => clusterIndexBySignal.set(s.id, ci)))

  const pinClusterBySlot = new Map<number, number>()
  const pinnedSlotByCluster = new Map<number, number>()
  for (const [si, sid] of pinSignalBySlot) {
    const ci = clusterIndexBySignal.get(sid)
    if (ci !== undefined) {
      pinClusterBySlot.set(si, ci)
      pinnedSlotByCluster.set(ci, si)
    }
  }

  const matchAllowed = (si: number, ci: number): boolean => {
    const forced = pinClusterBySlot.get(si)
    if (forced !== undefined) return forced === ci
    const pinnedSlot = pinnedSlotByCluster.get(ci)
    if (pinnedSlot !== undefined) return false
    return true
  }

  // 有序对位：记忆化 DFS。
  // 状态 (si, minCi, prevSlotIdx)：待分配节点 si、下一个可用簇 minCi、
  // 上一个已匹配节点 prevSlotIdx（分段节奏代价依赖它）。
  // 每个未匹配簇收 EXTRA_CLUSTER_COST，每个缺失节点收 MISSING_SLOT_COST。
  const edgeCost = (si: number, ci: number, prevSlotIdx: number, prevT: number | null): number => {
    const cp = checkpoints[si]
    const c = clusters[ci]
    let cost = PACE_WEIGHT * Math.abs(c.t - cp.order * race.paceSecPerLength)
    if (prevSlotIdx >= 0 && prevT !== null) {
      const prevCp = checkpoints[prevSlotIdx]
      const gapOrders = Math.max(1, cp.order - prevCp.order)
      const expectedGap = gapOrders * race.paceSecPerLength
      const delta = c.t - prevT
      cost += SEG_WEIGHT * Math.abs(delta - expectedGap)
      const lo = race.minSplitSec * gapOrders
      const hi = race.maxSplitSec * gapOrders
      if (delta < lo - EPS || delta > hi + EPS) cost += IMPLAUSIBLE_PENALTY
    }
    cost += DIAG_WEIGHT * Math.abs(si - ci)
    return cost
  }

  interface DfsResult {
    cost: number
    assign: (number | null)[]
  }
  const memo = new Map<string, DfsResult>()
  const dfs = (si: number, minCi: number, prevSlotIdx: number): DfsResult => {
    const key = `${si}|${minCi}|${prevSlotIdx}`
    const cached = memo.get(key)
    if (cached) return cached
    if (si >= n) {
      const res: DfsResult = { cost: (m - minCi) * EXTRA_CLUSTER_COST, assign: [] }
      memo.set(key, res)
      return res
    }
    // 上一个匹配的簇必为 minCi-1（每次匹配后指针推进到 ci+1）
    const prevT = minCi > 0 ? clusters[minCi - 1].t : null

    // 选项 A：当前节点缺失（人工锚定的节点不允许缺失）
    let best: DfsResult | null = null
    if (!pinClusterBySlot.has(si)) {
      const missingSub = dfs(si + 1, minCi, prevSlotIdx)
      if (Number.isFinite(missingSub.cost)) {
        best = { cost: MISSING_SLOT_COST + missingSub.cost, assign: [null, ...missingSub.assign] }
      }
    }

    // 选项 B：当前节点按时间顺序匹配某个簇
    for (let ci = minCi; ci < m; ci++) {
      if (!matchAllowed(si, ci)) continue
      const skipCost = (ci - minCi) * EXTRA_CLUSTER_COST
      const eCost = edgeCost(si, ci, prevSlotIdx, prevT)
      const sub = dfs(si + 1, ci + 1, si)
      if (!Number.isFinite(sub.cost)) continue
      const cand: DfsResult = { cost: skipCost + eCost + sub.cost, assign: [ci, ...sub.assign] }
      if (!best || cand.cost < best.cost - 1e-9) best = cand
    }
    if (!best) {
      // 锚定导致的交叉/不可行对位（例如人为选了时间倒置的信号）
      const infeasible: DfsResult = { cost: 1e9, assign: Array.from({ length: n - si }, () => null) }
      memo.set(key, infeasible)
      return infeasible
    }
    memo.set(key, best)
    return best
  }

  const aligned = dfs(0, 0, -1)
  const matchClusterOfSlot: (number | null)[] = aligned.assign

  // 组装节点结果
  const slots: ResolvedSlot[] = []
  const adoptedIds = new Set<string>()
  let prevAdoptedT: number | null = null
  let prevLabel = ''

  checkpoints.forEach((cp: CheckpointDef, si: number) => {
    const ci = matchClusterOfSlot[si]
    const cluster = ci === null ? null : clusters[ci]
    let signal: SignalView | null = null
    if (cluster) {
      const pinnedId = pinSignalBySlot.get(si)
      signal = pinnedId ? cluster.signals.find((s) => s.id === pinnedId) ?? adoptedDefault(cluster) : adoptedDefault(cluster)
      adoptedIds.add(signal.id)
    }

    const issues: ResolvedSlot['issues'] = []
    let splitSec: number | null = null
    if (signal && prevAdoptedT !== null) {
      splitSec = signal.t - prevAdoptedT
      if (splitSec < race.minSplitSec - EPS || splitSec > race.maxSplitSec + EPS) {
        issues.push({
          code: 'implausible-split',
          level: 'warn',
          message: `分段 ${fmtSec(splitSec)} 超出该场合理区间 ${race.minSplitSec}–${race.maxSplitSec}s，可能对错了趟次`,
        })
      }
    }
    if (cluster?.duplicate && signal) {
      const others = cluster.signals.filter((s) => s.id !== signal.id)
      const span = cluster.lastT - cluster.firstT
      issues.push({
        code: 'dup-suspect',
        level: 'warn',
        message: `同一触板位置有 ${cluster.signals.length} 条挨得很近的信号（跨度 ${span.toFixed(3)}s），疑似假触板双抖；当前采用 ${signal.id}，另有 ${others.map((s) => s.id).join('、')} 可选`,
      })
    }
    if (!signal) {
      issues.push({ code: 'missing', level: 'error', message: `缺少「${cp.label}」的触板信号，需要补登或改派` })
    } else if (prevAdoptedT !== null && signal.t <= prevAdoptedT + EPS) {
      issues.push({
        code: 'inversion',
        level: 'error',
        message: `时间倒置：「${cp.label}」${fmtTime(signal.t)} 不晚于上一节点「${prevLabel}」${fmtTime(prevAdoptedT)}`,
      })
    }

    let status: ResolvedSlot['status'] = 'ok'
    if (!signal) status = 'missing'
    else if (issues.some((x) => x.code === 'inversion')) status = 'conflict'
    else if (cluster?.duplicate) status = 'duplicate'
    else if (issues.length > 0) status = 'conflict'

    slots.push({ checkpoint: cp, cluster, signal, adoptedId: signal?.id ?? null, status, issues, splitSec })

    if (signal) {
      prevAdoptedT = signal.t
      prevLabel = cp.label
    }
  })

  const unusedSignals = laneViews.filter((v) => !adoptedIds.has(v.id))
  const duplicateGroups = clusters.filter((c) => c.duplicate)
  const issues = slots.flatMap((s) => s.issues.map((iss) => ({ ...iss, message: `[${s.checkpoint.label}] ${iss.message}` })))

  const mapping: Record<string, string | null> = {}
  for (const s of slots) mapping[s.checkpoint.id] = s.adoptedId

  const laneViewKey = laneViews.map((v) => v.id).sort().join(',')
  const signature = [
    race.id,
    lane,
    slots.map((s) => `${s.checkpoint.id}=${s.adoptedId ?? '-'}`).join('|'),
    `views=${laneViewKey}`,
    `excl=${Object.keys(data.excluded).sort().join(',')}`,
  ].join('#')

  const finishSlot = [...slots].reverse().find((s) => s.checkpoint.kind === 'finish')
  const complete = slots.every((s) => s.adoptedId !== null)

  return {
    raceId: race.id,
    lane,
    slots,
    clusters,
    unusedSignals,
    duplicateGroups,
    issues,
    mapping,
    signature,
    complete,
    hasIssues: issues.length > 0,
    finalTime: finishSlot?.signal?.t ?? null,
  }
}

/** 计算“把某条信号临时锚定到某节点”后的级联差异 */
export function previewChoice(
  race: RaceDef,
  lane: number,
  allViews: SignalView[],
  data: ReviewData,
  checkpointId: string,
  signalId: string,
): ChoicePreview {
  const before = resolveLane(race, lane, allViews, data)
  const after = resolveLane(race, lane, allViews, data, { extraPin: { checkpointId, signalId } })

  const changes: CascadeChange[] = race.checkpoints.map((cp, si) => {
    const b = before.slots[si]
    const a = after.slots[si]
    const changed = b.adoptedId !== a.adoptedId
    let detail = '对位与采用信号均不变'
    if (changed) {
      if (b.adoptedId && a.adoptedId) {
        const dt = (a.signal?.t ?? 0) - (b.signal?.t ?? 0)
        detail = `采用信号 ${b.adoptedId} → ${a.adoptedId}（时间差 ${fmtDelta(dt)}）`
      } else if (!a.adoptedId) {
        detail = `采用信号 ${b.adoptedId} → 该节点变为缺失`
      } else {
        detail = `原缺失 → 采用 ${a.adoptedId}`
      }
    } else if (a.signal && b.signal && a.signal.id === b.signal.id) {
      detail = '对位不变'
    }
    return {
      checkpointId: cp.id,
      label: cp.label,
      order: cp.order,
      beforeId: b.adoptedId,
      beforeT: b.signal?.t ?? null,
      afterId: a.adoptedId,
      afterT: a.signal?.t ?? null,
      changed,
      detail,
    }
  })

  const targetOrder = race.checkpoints.find((c) => c.id === checkpointId)?.order ?? -1
  const downstreamChanged = changes.some((c) => c.changed && c.order > targetOrder)

  return { checkpointId, signalId, preview: after, changes, downstreamChanged }
}

/** 补登合法性校验：禁止补在出发前、禁止与相邻已对位节点时间倒置 */
export function validateSupplement(
  race: RaceDef,
  lane: number,
  t: number,
  checkpointId: string,
  allViews: SignalView[],
  data: ReviewData,
): SupplementValidation {
  const errors: string[] = []
  const warnings: string[] = []
  const res = resolveLane(race, lane, allViews, data)
  const si = race.checkpoints.findIndex((c) => c.id === checkpointId)

  if (!Number.isFinite(t)) {
    return { ok: false, errors: ['请输入有效的比赛时间（秒，可带毫秒）'], warnings }
  }
  if (t < -EPS) {
    errors.push(`补登时间 ${fmtTime(t)} 早于出发发令时刻 0:00.000，无法采用。`)
  }
  if (si < 0) {
    errors.push('请选择补登对应的趟次节点。')
    return { ok: false, errors, warnings }
  }

  const target = race.checkpoints[si]
  const prev = res.slots.slice(0, si).reverse().find((s) => s.signal)
  const next = res.slots.slice(si + 1).find((s) => s.signal)
  const prevSignal = prev?.signal ?? null
  const nextSignal = next?.signal ?? null

  if (prevSignal && t <= prevSignal.t + EPS) {
    errors.push(
      `时间倒置：补登 ${fmtTime(t)} 不晚于上一趟「${prev!.checkpoint.label}」的 ${fmtTime(prevSignal.t)}，相邻两趟时间必须递增，无法采用。`,
    )
  }
  if (nextSignal && t >= nextSignal.t - EPS) {
    errors.push(
      `时间倒置：补登 ${fmtTime(t)} 不早于下一趟「${next!.checkpoint.label}」的 ${fmtTime(nextSignal.t)}，相邻两趟时间必须递增，无法采用。`,
    )
  }

  // 合理性提醒（不阻断）
  if (prevSignal) {
    const gap = t - prevSignal.t
    if (gap < race.minSplitSec - EPS || gap > race.maxSplitSec + EPS) {
      warnings.push(`与「${prev!.checkpoint.label}」的间隔为 ${fmtSec(gap)}，不在常见分段区间 ${race.minSplitSec}–${race.maxSplitSec}s 内，请核对。`)
    }
  }
  if (target.kind !== 'start' && res.slots[si]?.signal) {
    warnings.push(`「${target.label}」当前已有采用信号 ${res.slots[si].signal?.id}；本次补登将作为候选，需要在复核中选定。`)
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    prevLabel: prev?.checkpoint.label,
    prevT: prevSignal ? prevSignal.t : undefined,
    nextLabel: next?.checkpoint.label,
    nextT: nextSignal ? nextSignal.t : undefined,
  }
}

/** 两条对位结果之间的节点级差异（改派预览 / 操作对比用） */
export interface SlotDiff {
  checkpointId: string
  label: string
  order: number
  beforeId: string | null
  beforeT: number | null
  afterId: string | null
  afterT: number | null
  changed: boolean
}

export function diffResolutions(before: LaneResolution, after: LaneResolution): SlotDiff[] {
  return before.slots.map((b, si) => {
    const a = after.slots[si]
    const changed = b.adoptedId !== a.adoptedId
    return {
      checkpointId: b.checkpoint.id,
      label: b.checkpoint.label,
      order: b.checkpoint.order,
      beforeId: b.adoptedId,
      beforeT: b.signal?.t ?? null,
      afterId: a.adoptedId,
      afterT: a.signal?.t ?? null,
      changed,
    }
  })
}

/** 一条信号按比赛时间应插在哪一趟（原始面板的“时间定位”提示，不重排原始记录） */
export function placementHint(v: SignalView, res: LaneResolution): string {
  for (const slot of res.slots) {
    if (slot.adoptedId === v.id) return `对位「${slot.checkpoint.label}」· 已采用`
    if (slot.cluster?.signals.some((s) => s.id === v.id)) {
      return `属于「${slot.checkpoint.label}」同一触板簇 · 候选未采用`
    }
  }
  const timed = res.slots.filter((s) => s.signal).map((s) => ({ label: s.checkpoint.label, t: s.signal!.t }))
  const before = [...timed].reverse().find((x) => x.t < v.t - EPS)
  const after = timed.find((x) => x.t > v.t + EPS)
  if (!before && !after) return '暂无可参照的趟次时间'
  if (!before) return `按比赛时间早于「${after!.label}」，应插在出发附近`
  if (!after) return `按比赛时间晚于「${before.label}」，应插在最后一趟之后`
  return `按比赛时间插在「${before.label}」(${fmtTime(before.t)}) 与「${after.label}」(${fmtTime(after.t)}) 之间`
}

/** 原始信号在本硬件泳道内的接收顺位 / 比赛时间顺位，用于识别迟到包 */
export interface ReceiptAnalysis {
  laneReceiptRank: number
  laneTimeRank: number
  late: boolean
}

export function analyzeReceiptOrder(raw: RawSignal[]): Map<string, ReceiptAnalysis> {
  const map = new Map<string, ReceiptAnalysis>()
  const byLane = new Map<number, RawSignal[]>()
  for (const r of raw) {
    const arr = byLane.get(r.rawLane) ?? []
    arr.push(r)
    byLane.set(r.rawLane, arr)
  }
  for (const [, arr] of byLane) {
    const byReceipt = [...arr].sort((a, b) => a.seq - b.seq)
    const byTime = [...arr].sort((a, b) => a.t - b.t || a.seq - b.seq)
    byReceipt.forEach((r, idx) => {
      const timeRank = byTime.findIndex((x) => x.id === r.id) + 1
      map.set(r.id, {
        laneReceiptRank: idx + 1,
        laneTimeRank: timeRank,
        late: Boolean(r.latePacket) || idx + 1 - timeRank >= 2,
      })
    })
  }
  return map
}

/** 事务补丁应用（store 与测试共用） */
export function applyPatch(data: ReviewData, patch: Patch): void {
  switch (patch.type) {
    case 'pin':
      if (patch.value === null) delete data.pins[patch.key]
      else data.pins[patch.key] = patch.value
      break
    case 'exclude':
      if (patch.value === null) delete data.excluded[patch.signalId]
      else data.excluded[patch.signalId] = patch.value
      break
    case 'addSupplement':
      data.supplements.push(patch.supplement)
      break
    case 'removeSupplement': {
      const idx = data.supplements.findIndex((s) => s.id === patch.id)
      if (idx >= 0) data.supplements.splice(idx, 1)
      break
    }
    case 'laneOverride':
      if (patch.lane === null) delete data.laneOverrides[patch.signalId]
      else data.laneOverrides[patch.signalId] = patch.lane
      break
    case 'confirm':
      if (patch.value === null) delete data.confirmed[patch.lane]
      else data.confirmed[patch.lane] = patch.value
      break
  }
}
