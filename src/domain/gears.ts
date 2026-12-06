import type { BikeSetup, Gear, GearSelection, SpeedUnit } from './types'

export const KMH_PER_MPH = 1.609344
export const MM_PER_INCH = 25.4
const rpmToHz = (rpm: number) => rpm / 60

/** 链条中心线与飞轮片中心线的横向距离, 取绝对值 */
export function chainlineOffset(setup: BikeSetup, ringIndex: number, cogIndex: number): number {
  const ring = setup.chainrings[ringIndex]
  const cog = setup.cogs[cogIndex]
  if (!ring || !cog) return Number.NaN
  return Math.abs(ring.chainlineMm - cog.chainlineMm)
}

/** 单档的全部数值 */
export function computeGear(setup: BikeSetup, ringIndex: number, cogIndex: number, wheelCircMm: number): Gear {
  const ring = setup.chainrings[ringIndex]
  const cog = setup.cogs[cogIndex]
  const ratio = ring.teeth / cog.teeth
  const developmentM = (ratio * wheelCircMm) / 1000
  const chainlineMm = chainlineOffset(setup, ringIndex, cogIndex)
  return {
    ringIndex,
    cogIndex,
    ringTeeth: ring.teeth,
    cogTeeth: cog.teeth,
    ratio,
    developmentM,
    chainlineMm,
    restricted: chainlineMm > setup.chainlineLimitMm + 1e-9,
  }
}

export function allGears(setup: BikeSetup, wheelCircMm: number = setup.wheelCircumferenceMm): Gear[] {
  const out: Gear[] = []
  for (let r = 0; r < setup.chainrings.length; r++) {
    for (let c = 0; c < setup.cogs.length; c++) out.push(computeGear(setup, r, c, wheelCircMm))
  }
  return out
}

/** 速度 = 踏频(rpm)/60 × 每圈前进(m) × 3.6 (km/h) */
export function speedKmh(gear: Gear, cadenceRpm: number): number {
  return rpmToHz(cadenceRpm) * gear.developmentM * 3.6
}

export function speedMph(gear: Gear, cadenceRpm: number): number {
  return speedKmh(gear, cadenceRpm) / KMH_PER_MPH
}

/** 给定目标速度与档位, 反解所需踏频 (rpm) */
export function cadenceForSpeed(gear: Gear, speed: number, unit: SpeedUnit): number {
  const kmh = unit === 'kmh' ? speed : speed * KMH_PER_MPH
  return (kmh * 1000) / 60 / gear.developmentM
}

export function speedInUnit(gear: Gear, cadenceRpm: number, unit: SpeedUnit): number {
  return unit === 'kmh' ? speedKmh(gear, cadenceRpm) : speedMph(gear, cadenceRpm)
}

export function convertSpeed(value: number, from: SpeedUnit, to: SpeedUnit): number {
  if (from === to) return value
  return from === 'kmh' ? value / KMH_PER_MPH : value * KMH_PER_MPH
}

export interface CadenceBand {
  /** 该档位在此速度下所需的精确踏频 */
  exact: number
  min: number
  max: number
}

/**
 * 同一速度下, 某档位的可接受踏频区间:
 * 以精确踏频为中心, 上下浮动 tolerancePct%。
 */
export function cadenceBandForSpeed(gear: Gear, speed: number, unit: SpeedUnit, tolerancePct: number): CadenceBand {
  const exact = cadenceForSpeed(gear, speed, unit)
  return { exact, min: exact * (1 - tolerancePct / 100), max: exact * (1 + tolerancePct / 100) }
}

export type MatchKind = 'exact' | 'close' | 'other'

export interface GearMatch {
  gear: Gear
  /** 该档位在目标速度下的精确踏频 */
  exactCadence: number
  /** 偏离参考踏频多少 rpm (正=需要更快踩) */
  deltaRpm: number
  /** 偏离比例 % */
  deltaPct: number
  sameSpeed: boolean
  close: boolean
  restricted: boolean
  kind: MatchKind
}

export interface BandMatchResult {
  targetSpeed: number
  referenceCadence: number
  tolerancePct: number
  /** 目标速度下所有档, 按 |需要踏频 - 参考踏频| 由小到大 */
  all: GearMatch[]
  exact: GearMatch[]
  close: GearMatch[]
}

/**
 * 找出目标速度下"刚好同速"与"只是接近"的档位:
 * 同速 = 该档需要的踏频落在参考踏频 ±tolerance%;
 * 接近 = 再放宽 closeFactor 倍仍在范围内, 但不算同速。
 * 单档自身的验收区间 (min,max) 也在 match 中保留。
 */
export function matchGearsAtSpeed(
  setup: BikeSetup,
  targetSpeed: number,
  unit: SpeedUnit,
  referenceCadence: number,
  wheelCircMm: number,
  tolerancePct: number,
  closeFactor = 2,
): BandMatchResult {
  const acceptedMin = referenceCadence * (1 - tolerancePct / 100)
  const acceptedMax = referenceCadence * (1 + tolerancePct / 100)
  const closeMin = referenceCadence * (1 - (tolerancePct * closeFactor) / 100)
  const closeMax = referenceCadence * (1 + (tolerancePct * closeFactor) / 100)

  const all = allGears(setup, wheelCircMm)
    .map((gear) => {
      const exactCadence = cadenceForSpeed(gear, targetSpeed, unit)
      const deltaRpm = exactCadence - referenceCadence
      const deltaPct = referenceCadence === 0 ? 0 : (deltaRpm / referenceCadence) * 100
      const sameSpeed = exactCadence >= acceptedMin - 1e-9 && exactCadence <= acceptedMax + 1e-9
      const close =
        !sameSpeed && exactCadence >= closeMin - 1e-9 && exactCadence <= closeMax + 1e-9
      return {
        gear,
        exactCadence,
        deltaRpm,
        deltaPct,
        sameSpeed,
        close,
        restricted: gear.restricted,
        kind: sameSpeed ? ('exact' as const) : close ? ('close' as const) : ('other' as const),
      }
    })
    .sort((a, b) => Math.abs(a.deltaRpm) - Math.abs(b.deltaRpm))

  return {
    targetSpeed,
    referenceCadence,
    tolerancePct,
    all,
    exact: all.filter((m) => m.sameSpeed),
    close: all.filter((m) => m.close),
  }
}

/* ------------------------------------------------------------------ */
/* 换档路线                                                            */
/* ------------------------------------------------------------------ */

export interface ShiftStep {
  index: number
  from: Gear
  to: Gear
  changed: 'rear' | 'front'
  /** 这一步落到的档位本身受限 */
  toRestricted: boolean
  direction: string
}

export interface ShiftPlan {
  strategy: 'rear-first' | 'front-first'
  steps: ShiftStep[]
  /** 路线落到的受限档 (含中间跨过的) */
  restrictedVisited: Gear[]
  /** 与源车同前盘、偏移超限但因后飞轮不走那条路而未经过的档 */
  restrictedAvoided: Gear[]
  /** 整车上所有受限档 */
  allRestricted: Gear[]
  end: Gear
  note: string
  /** 每一步之后在该档位 (锁踏频) 下的速度 km/h */
  stepSpeeds: number[]
  /** 目标本身是受限档时, 指出这一点 (路线不会替你改判) */
  warning: string | null
}

interface RawVisit {
  from: Gear
  to: Gear
  changed: 'rear' | 'front'
}

function rearWalk(setup: BikeSetup, startRing: number, startCog: number, targetCog: number, wheelCircMm: number): RawVisit[] {
  const visits: RawVisit[] = []
  let cog = startCog
  let from = computeGear(setup, startRing, cog, wheelCircMm)
  const dir = targetCog > cog ? 1 : -1
  while (cog !== targetCog) {
    cog += dir
    const to = computeGear(setup, startRing, cog, wheelCircMm)
    visits.push({ from, to, changed: 'rear' })
    from = to
  }
  return visits
}

function frontWalk(setup: BikeSetup, ring: number, cog: number, targetRing: number, wheelCircMm: number): RawVisit {
  const from = computeGear(setup, ring, cog, wheelCircMm)
  const to = computeGear(setup, targetRing, cog, wheelCircMm)
  return { from, to, changed: 'front' }
}

/** 候选路径: 先在当前前盘上把后飞轮走到目标片, 再换前盘 */
function rearFirst(setup: BikeSetup, from: GearSelection, to: GearSelection, wheelCircMm: number): RawVisit[] {
  const visits = rearWalk(setup, from.ringIndex, from.cogIndex, to.cogIndex, wheelCircMm)
  if (from.ringIndex !== to.ringIndex) {
    visits.push(frontWalk(setup, from.ringIndex, to.cogIndex, to.ringIndex, wheelCircMm))
  }
  return visits
}

/** 候选路径: 先换前盘, 再把后飞轮走到目标片 */
function frontFirst(setup: BikeSetup, from: GearSelection, to: GearSelection, wheelCircMm: number): RawVisit[] {
  const visits: RawVisit[] = []
  if (from.ringIndex !== to.ringIndex) {
    visits.push(frontWalk(setup, from.ringIndex, from.cogIndex, to.ringIndex, wheelCircMm))
  }
  visits.push(...rearWalk(setup, to.ringIndex, from.cogIndex, to.cogIndex, wheelCircMm))
  return visits
}

function evaluate(setup: BikeSetup, visits: RawVisit[], strategy: ShiftPlan['strategy'], wheelCircMm: number, cadenceRpm: number): ShiftPlan {
  const steps: ShiftStep[] = visits.map((v, i) => {
    const direction =
      v.changed === 'front'
        ? v.to.ringTeeth > v.from.ringTeeth
          ? '前盘换大'
          : '前盘换小'
        : v.to.cogTeeth > v.from.cogTeeth
          ? '后飞轮降档(变轻)'
          : '后飞轮升档(变重)'
    return {
      index: i,
      from: v.from,
      to: v.to,
      changed: v.changed,
      toRestricted: v.to.restricted,
      direction,
    }
  })
  const restrictedVisited: Gear[] = []
  for (const s of steps) {
    if (
      s.toRestricted &&
      !restrictedVisited.some((g) => g.ringIndex === s.to.ringIndex && g.cogIndex === s.to.cogIndex)
    ) {
      restrictedVisited.push(s.to)
    }
  }
  const end = visits.length ? visits[visits.length - 1].to : computeGear(setup, 0, 0, wheelCircMm)
  const allRestricted = allGears(setup, wheelCircMm).filter((g) => g.restricted)
  const restrictedAvoided = allRestricted.filter(
    (g) =>
      !restrictedVisited.some((v) => v.ringIndex === g.ringIndex && v.cogIndex === g.cogIndex) &&
      (g.ringIndex === steps[0]?.from.ringIndex || g.ringIndex === end.ringIndex) &&
      (g.cogIndex < Math.min(visits[0]?.from.cogIndex ?? 0, end.cogIndex) || g.cogIndex > Math.max(visits[0]?.from.cogIndex ?? 0, end.cogIndex)),
  )
  const stepSpeeds = [speedKmh(visits[0]?.from ?? end, cadenceRpm), ...visits.map((v) => speedKmh(v.to, cadenceRpm))]
  const note =
    restrictedVisited.length === 0
      ? '路线避开了所有受限档。'
      : `路线中途落到 ${restrictedVisited.length} 个受限档, 已在过程中标注原因。`
  const warning = end.restricted
    ? `目标档 ${end.ringTeeth}/${end.cogTeeth}T 本身就是受限档 (偏移 ${end.chainlineMm.toFixed(1)}mm > ${setup.chainlineLimitMm}mm)。练习可以到达, 但实际骑行不要长期停在这一档。`
    : null
  return { strategy, steps, restrictedVisited, restrictedAvoided, allRestricted, end, note, stepSpeeds, warning }
}

/**
 * 按"一次只换一格"的连续换档过程, 比较两种先后顺序, 选受限档更少的路线。
 * 跨过受限档会在 step 上标出来, 并在 note 里描述为何不能直接跳到目标档。
 */
export function planShift(
  setup: BikeSetup,
  from: GearSelection,
  to: GearSelection,
  wheelCircMm: number,
  cadenceRpm = 80,
): ShiftPlan {
  const rear = evaluate(setup, rearFirst(setup, from, to, wheelCircMm), 'rear-first', wheelCircMm, cadenceRpm)
  const front = evaluate(setup, frontFirst(setup, from, to, wheelCircMm), 'front-first', wheelCircMm, cadenceRpm)

  if (rear.restrictedVisited.length <= front.restrictedVisited.length) {
    return { ...rear, note: planNote(rear) }
  }
  return { ...front, note: planNote(front) }
}

function planNote(plan: ShiftPlan): string {
  const prefix =
    plan.strategy === 'front-first'
      ? '先前盘、后飞轮: 先换前盘可让整段后飞轮都在安全偏移内。'
      : '先飞轮、后前盘: 保持前盘不变, 先把后飞轮走到目标片。'
  const extra =
    plan.restrictedVisited.length === 0
      ? '全程没有受限档。'
      : `路线落到 ${plan.restrictedVisited.length} 个受限档 (${plan.restrictedVisited
          .map((g) => `${g.ringTeeth}/${g.cogTeeth}T`)
          .join('、')}), 原因已标在对应步骤; 这些档只能短时间通过, 不能长期骑。`
  const avoided =
    plan.restrictedAvoided.length === 0
      ? ''
      : `另有 ${plan.restrictedAvoided.length} 个受限档不在路线上 (${plan.restrictedAvoided
          .map((g) => `${g.ringTeeth}/${g.cogTeeth}T`)
          .join('、')}), 这次没有经过。`
  return `${prefix}${extra}${avoided}`
}

/* ------------------------------------------------------------------ */
/* 两车比较                                                            */
/* ------------------------------------------------------------------ */

export type LockMode = 'speed' | 'cadence'

export interface CompareCandidate {
  gear: Gear
  /** 在该车锁定的踏频下, 用此档的速度 (km/h 或 mph) */
  speedAtLock: number
  /** 为达到锁定速度需要的踏频 */
  cadenceForLockSpeed: number
  speedGapPct: number
  cadenceGapRpm: number
  restricted: boolean
  ok: boolean
}

export interface CompareResult {
  mode: LockMode
  lockSpeed: number
  lockCadence: number
  referenceGear: Gear
  targetSetup: BikeSetup
  candidates: CompareCandidate[]
  matches: CompareCandidate[]
  /** 无满足档时的最近档 */
  nearest: CompareCandidate
  /** 屏幕上保留的差值说明 */
  gapText: string
}

/**
 * 锁定源车的速度或踏频, 在目标车上寻找满足条件的档。
 * 速度锁定: 目标档需要的踏频落在锁踏频 ±tol%。
 * 踏频锁定: 目标档在锁踏频下速度落在锁速度 ±tol%。
 * 都不满足时 nearest 为最接近档, gapText 给出差多少。
 */
export function compareSetups(
  referenceGear: Gear,
  targetSetup: BikeSetup,
  targetWheelMm: number,
  mode: LockMode,
  speed: number,
  cadence: number,
  unit: SpeedUnit,
  tolerancePct: number,
): CompareResult {
  const candidates: CompareCandidate[] = allGears(targetSetup, targetWheelMm)
    .map((gear) => {
      const cadenceForLockSpeed = cadenceForSpeed(gear, speed, unit)
      const speedAtLock = speedInUnit(gear, cadence, unit)
      const cadenceGapRpm = cadenceForLockSpeed - cadence
      const speedGapPct =
        speed === 0 ? 0 : ((speedAtLock - speed) / speed) * 100
      const ok =
        mode === 'speed'
          ? Math.abs(cadenceGapRpm) <= cadence * (tolerancePct / 100) + 1e-9
          : Math.abs(speedGapPct) <= tolerancePct + 1e-9
      return {
        gear,
        speedAtLock,
        cadenceForLockSpeed,
        speedGapPct,
        cadenceGapRpm,
        restricted: gear.restricted,
        ok,
      }
    })
    .sort((a, b) =>
      mode === 'speed' ? Math.abs(a.cadenceGapRpm) - Math.abs(b.cadenceGapRpm) : Math.abs(a.speedGapPct) - Math.abs(b.speedGapPct),
    )

  const matches = candidates.filter((c) => c.ok)
  const nearest = candidates[0]
  const unitLabel = unit === 'kmh' ? 'km/h' : 'mph'
  const gapText =
    matches.length > 0
      ? `${matches.length} 个档位满足锁定条件。`
      : mode === 'speed'
        ? `没有档位能在 ±${tolerancePct}% 踏频内达到 ${speed.toFixed(1)} ${unitLabel}; 最近档 ${nearest.gear.ringTeeth}/${nearest.gear.cogTeeth}T 需要 ${nearest.cadenceForLockSpeed.toFixed(1)} rpm, 差 ${nearest.cadenceGapRpm.toFixed(1)} rpm (${nearest.cadenceGapRpm > 0 ? '踩快' : '踩慢'})。`
        : `没有档位在 ${cadence.toFixed(0)} rpm 下把速度保持在 ±${tolerancePct}% 内; 最近档 ${nearest.gear.ringTeeth}/${nearest.gear.cogTeeth}T 为 ${nearest.speedAtLock.toFixed(1)} ${unitLabel}, 差 ${Math.abs(nearest.speedAtLock - speed).toFixed(1)} ${unitLabel}。`

  return {
    mode,
    lockSpeed: speed,
    lockCadence: cadence,
    referenceGear,
    targetSetup,
    candidates,
    matches,
    nearest,
    gapText,
  }
}

/* ------------------------------------------------------------------ */
/* 换档对照数据                                                       */
/* ------------------------------------------------------------------ */

export interface ComparisonRow {
  gear: Gear
  /** 在参考踏频 (或该车当前踏频) 下这一档的速度 */
  speedAtCadence: number
  /** 和前一档相比, 每圈前进的变化 % (首档为 null) */
  stepPct: number | null
}

/**
 * 升序排列的完整换档对照表:
 * 每档的传动比、每圈前进、当前踏频下速度, 以及与相邻档的跨度。
 * 用于页面上展示"哪一档跳得太大"以及可下载的对照表。
 */
export function comparisonRows(
  setup: BikeSetup,
  wheelCircMm: number,
  cadenceRpm: number,
): ComparisonRow[] {
  return allGears(setup, wheelCircMm)
    .sort((a, b) => a.developmentM - b.developmentM)
    .map((gear, i, arr) => ({
      gear,
      speedAtCadence: speedKmh(gear, cadenceRpm),
      stepPct: i === 0 ? null : (gear.developmentM / arr[i - 1].developmentM - 1) * 100,
    }))
}

/** 找出跨度超过阈值 % 的相邻档 (跳档过大) */
export function bigJumps(rows: ComparisonRow[], thresholdPct: number): { lower: Gear; upper: Gear; stepPct: number }[] {
  const out: { lower: Gear; upper: Gear; stepPct: number }[] = []
  for (let i = 1; i < rows.length; i++) {
    const step = rows[i].stepPct
    if (step !== null && step >= thresholdPct && rows[i].gear.ringIndex === rows[i - 1].gear.ringIndex) {
      out.push({ lower: rows[i - 1].gear, upper: rows[i].gear, stepPct: step })
    }
  }
  return out
}

/** 不同盘片组合之间传动比几乎重叠的档 (差 < pct%) */
export function overlappingRatios(
  rows: ComparisonRow[],
  thresholdPct: number,
): { a: Gear; b: Gear; diffPct: number }[] {
  const out: { a: Gear; b: Gear; diffPct: number }[] = []
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i].gear
      const b = rows[j].gear
      if (a.ringIndex === b.ringIndex) continue
      const diffPct = Math.abs(a.ratio / b.ratio - 1) * 100
      if (diffPct < thresholdPct) out.push({ a, b, diffPct })
    }
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 可导出的对照表                                                     */
/* ------------------------------------------------------------------ */

export function comparisonCsv(rows: ComparisonRow[], unit: SpeedUnit): string {
  const head = ['传动比', '前盘T', '飞轮T', `每圈前进(m)`, `踏频80rpm速度(${unit})`, '相邻跨度%', '链条偏移mm', '限制']
  const lines = [head.join(',')]
  for (const row of rows) {
    lines.push(
      [
        row.gear.ratio.toFixed(2),
        row.gear.ringTeeth,
        row.gear.cogTeeth,
        row.gear.developmentM.toFixed(3),
        (unit === 'kmh' ? row.speedAtCadence : row.speedAtCadence / KMH_PER_MPH).toFixed(2),
        row.stepPct === null ? '' : row.stepPct.toFixed(1),
        row.gear.chainlineMm.toFixed(1),
        row.gear.restricted ? '受限' : '可用',
      ].join(','),
    )
  }
  return lines.join('\n')
}

/** 某档在某踏频下的速度, 按显示单位返回 */
export function displaySpeed(gear: Gear, cadenceRpm: number, unit: SpeedUnit): number {
  return speedInUnit(gear, cadenceRpm, unit)
}
