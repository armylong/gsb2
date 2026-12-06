// 信号生成、采样、峰检测与相位差复查的纯函数核心。
// 不依赖 Vue，便于单元测试与导出复用。

import type { ChannelParams, LabParams, SamplingConfig } from './types'

export const TAU = Math.PI * 2
export const DEG = Math.PI / 180

/** 配色（已通过 dataviz 暗色配色校验，表面 #0b1220） */
export const PALETTE = {
  surface: '#0b1220',
  ch1: '#0e8ca3',
  ch1Bright: '#3fc6d8',
  ch2: '#b97a12',
  ch2Bright: '#e8b04b',
  ref: '#8d55d6',
  refBright: '#b794f4',
  trace: '#dce7f5',
  grid: 'rgba(148, 163, 184, 0.13)',
  gridStrong: 'rgba(148, 163, 184, 0.24)',
  axis: 'rgba(148, 163, 184, 0.55)',
  text: '#93a4bd',
  textStrong: '#dbe6f5',
  good: '#34d399',
  warn: '#fbbf24',
  bad: '#f87171',
  info: '#60a5fa',
  geometry: '#86efac',
} as const

export const CHANNEL_META = [
  { id: 1 as const, key: 'ch1' as const, short: 'CH1', name: '通道 1', color: PALETTE.ch1, bright: PALETTE.ch1Bright },
  { id: 2 as const, key: 'ch2' as const, short: 'CH2', name: '通道 2', color: PALETTE.ch2, bright: PALETTE.ch2Bright },
]

/** 把角度归一化到 (-180, 180] */
export function normDeg(d: number): number {
  if (!Number.isFinite(d)) return 0
  let x = ((d % 360) + 360) % 360
  if (x > 180) x -= 360
  // 避免 -0
  return x === 0 ? 0 : x
}

/** 正弦信号瞬时值：u(t) = DC + A·sin(2π f t + φ) */
export function signalAt(ch: ChannelParams, t: number): number {
  return ch.offset + ch.amplitude * Math.sin(TAU * ch.frequency * t + ch.phaseDeg * DEG)
}

/**
 * 第 k 个理想正峰时刻。
 * 峰满足 2π f t + φ = π/2 + 2π k  →  t = (k + 1/4 − φ/360) / f
 */
export function peakTime(ch: ChannelParams, k: number): number {
  return (k + 0.25 - ch.phaseDeg / 360) / ch.frequency
}

export interface IdealPeak {
  k: number
  t: number
  /** 理想峰值电压 = DC + A */
  value: number
}

/** 落在 [0, tMax] 内的全部理想峰 */
export function idealPeaks(ch: ChannelParams, tMax: number): IdealPeak[] {
  const phi = ch.phaseDeg / 360
  const kLo = Math.ceil(phi - 0.25 - 1e-9)
  const kHi = Math.floor(tMax * ch.frequency + phi - 0.25 + 1e-9)
  const out: IdealPeak[] = []
  for (let k = kLo; k <= kHi; k++) {
    const t = (k + 0.25 - phi) / ch.frequency
    if (t >= -1e-7 && t <= tMax + 1e-7) {
      out.push({ k, t: Math.min(tMax, Math.max(0, t)), value: ch.offset + ch.amplitude })
    }
  }
  return out
}

export interface SampleSet {
  dt: number
  targetWindow: number
  /** 实际采样跨度 = intervals * dt（与期望显示时间可能有取整差异） */
  duration: number
  intervals: number
  /** 样点总数 = intervals + 1（首尾都包含） */
  count: number
  t: Float64Array
  y1: Float64Array
  y2: Float64Array
  /** 同一时刻的理想连续值，用于样点/理想对照 */
  ideal1: Float64Array
  ideal2: Float64Array
}

/** 按 dt 对当前窗口采样，首尾包含 */
export function buildSampleSet(p: LabParams, s: SamplingConfig): SampleSet {
  const dt = Math.max(1e-6, s.dt)
  const intervals = Math.max(2, Math.round(s.windowSec / dt))
  const count = intervals + 1
  const t = new Float64Array(count)
  const y1 = new Float64Array(count)
  const y2 = new Float64Array(count)
  const ideal1 = new Float64Array(count)
  const ideal2 = new Float64Array(count)
  for (let i = 0; i < count; i++) {
    const ti = i * dt
    t[i] = ti
    y1[i] = p.ch1.offset + p.ch1.amplitude * Math.sin(TAU * p.ch1.frequency * ti + p.ch1.phaseDeg * DEG)
    y2[i] = p.ch2.offset + p.ch2.amplitude * Math.sin(TAU * p.ch2.frequency * ti + p.ch2.phaseDeg * DEG)
    ideal1[i] = y1[i]
    ideal2[i] = y2[i]
  }
  return { dt, targetWindow: s.windowSec, duration: intervals * dt, intervals, count, t, y1, y2, ideal1, ideal2 }
}

export interface DenseTrace {
  n: number
  t: Float64Array
  y1: Float64Array
  y2: Float64Array
}

/** 高密度理想连续曲线（绘图与几何测量用），与采样折线形成对照 */
export function buildDenseTrace(p: LabParams, duration: number, n = 3200): DenseTrace {
  const t = new Float64Array(n)
  const y1 = new Float64Array(n)
  const y2 = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const ti = (i / (n - 1)) * duration
    t[i] = ti
    y1[i] = signalAt(p.ch1, ti)
    y2[i] = signalAt(p.ch2, ti)
  }
  return { n, t, y1, y2 }
}

export interface SamplePeak {
  index: number
  t: number
  value: number
}

/** 从样点序列中检出局部峰（含端点峰；等值平台取靠后者） */
export function detectSamplePeaks(y: Float64Array, dt: number): SamplePeak[] {
  const peaks: SamplePeak[] = []
  const n = y.length
  if (n === 0) return peaks
  if (n === 1) return [{ index: 0, t: 0, value: y[0] }]
  if (y[0] >= y[1]) peaks.push({ index: 0, t: 0, value: y[0] })
  for (let i = 1; i < n - 1; i++) {
    if (y[i] > y[i - 1] && y[i] >= y[i + 1]) {
      peaks.push({ index: i, t: i * dt, value: y[i] })
    }
  }
  if (y[n - 1] >= y[n - 2]) peaks.push({ index: n - 1, t: (n - 1) * dt, value: y[n - 1] })
  return peaks
}

export type PeakRowStatus = 'ok' | 'weak' | 'missed'

export interface PeakRow {
  idealK: number
  idealT: number
  idealValue: number
  /** 离理想峰时刻最近的样点 */
  nearestIndex: number
  sampleT: number
  sampleValue: number
  /** 样点相对理想峰的幅值损失（V，已扣除直流意义下的振幅差） */
  amplitudeLoss: number
  /** 最近样点与理想峰的时间差（秒） */
  timeError: number
  /** 配对到的样点局部峰（可能为 null） */
  sampledPeak: SamplePeak | null
  status: PeakRowStatus
}

export interface ChannelAudit {
  channel: 1 | 2
  period: number
  cycles: number
  samplesPerCycle: number
  idealPeaks: IdealPeak[]
  samplePeaks: SamplePeak[]
  rows: PeakRow[]
  missedCount: number
  weakCount: number
  okCount: number
  sampleMax: number
  idealMax: number
  sampleMin: number
  idealMin: number
}

/** 对一路通道做采样质量审计：理想峰 vs 样点峰、漏峰、低估 */
export function auditChannel(channel: 1 | 2, ch: ChannelParams, y: Float64Array, dt: number, duration: number): ChannelAudit {
  const period = ch.frequency > 0 ? 1 / ch.frequency : Infinity
  const cycles = duration / period
  const samplesPerCycle = period / dt
  const ideals = idealPeaks(ch, duration)
  const samplePeaks = detectSamplePeaks(y, dt)
  const rows: PeakRow[] = ideals.map((ip) => {
    const nearestIndex = Math.max(0, Math.min(y.length - 1, Math.round(ip.t / dt)))
    const sampleT = nearestIndex * dt
    const sampleValue = y[nearestIndex]
    const timeError = Math.abs(sampleT - ip.t)
    // 找时间上最近的样点局部峰
    let best: SamplePeak | null = null
    let bestDist = Infinity
    for (const sp of samplePeaks) {
      const d = Math.abs(sp.t - ip.t)
      if (d < bestDist) {
        bestDist = d
        best = sp
      }
    }
    const amplitudeLoss = ip.value - sampleValue
    let status: PeakRowStatus = 'ok'
    if (!best || bestDist > dt + 1e-9) {
      status = 'missed'
    } else if (ch.amplitude > 1e-9 && (ip.value - sampleValue) > 0.1 * ch.amplitude) {
      status = 'weak'
    }
    return {
      idealK: ip.k,
      idealT: ip.t,
      idealValue: ip.value,
      nearestIndex,
      sampleT,
      sampleValue,
      amplitudeLoss,
      timeError,
      sampledPeak: status === 'missed' ? null : best,
      status,
    }
  })
  let sampleMax = -Infinity
  let sampleMin = Infinity
  for (const v of y) {
    if (v > sampleMax) sampleMax = v
    if (v < sampleMin) sampleMin = v
  }
  return {
    channel,
    period,
    cycles,
    samplesPerCycle,
    idealPeaks: ideals,
    samplePeaks,
    rows,
    missedCount: rows.filter((r) => r.status === 'missed').length,
    weakCount: rows.filter((r) => r.status === 'weak').length,
    okCount: rows.filter((r) => r.status === 'ok').length,
    sampleMax: Number.isFinite(sampleMax) ? sampleMax : 0,
    idealMax: ch.offset + ch.amplitude,
    sampleMin: Number.isFinite(sampleMin) ? sampleMin : 0,
    idealMin: ch.offset - ch.amplitude,
  }
}

/** 有理数频率比识别（用于判断李萨如图多久闭合），返回 a:b（f1:f2 = a:b） */
export function rationalRatio(f1: number, f2: number, maxDen = 240): { a: number; b: number; commonPeriod: number; error: number } | null {
  if (!(f1 > 0) || !(f2 > 0)) return null
  const r = f1 / f2
  // 连分数展开
  const cf: number[] = []
  let x = r
  for (let i = 0; i < 16; i++) {
    const a = Math.floor(x)
    cf.push(a)
    const frac = x - a
    if (frac < 1e-12) break
    x = 1 / frac
  }
  // 渐近分数递推：p_n = a_n·p_{n-1} + p_{n-2}
  let pPrev2 = 0
  let pPrev1 = 1
  let qPrev2 = 1
  let qPrev1 = 0
  let best: { a: number; b: number; err: number } | null = null
  for (const ai of cf) {
    const p = ai * pPrev1 + pPrev2
    const q = ai * qPrev1 + qPrev2
    if (q > maxDen) break
    const err = Math.abs(r - p / q) / r
    if (!best || err < best.err) best = { a: p, b: q, err }
    pPrev2 = pPrev1
    pPrev1 = p
    qPrev2 = qPrev1
    qPrev1 = q
  }
  if (best && best.err < 2e-4) {
    return { a: best.a, b: best.b, commonPeriod: best.a / f1, error: best.err }
  }
  return null
}

export interface CoverageInfo {
  duration: number
  dt: number
  count: number
  cycles1: number
  cycles2: number
  spp1: number
  spp2: number
  sameFrequency: boolean
  frequencyDelta: number
  ratio: { a: number; b: number; commonPeriod: number; error: number } | null
  /** 完整李萨如轨迹周期（秒）；同频为 1/f，异频为有理比公共周期 */
  figurePeriod: number | null
  /** 显示窗口覆盖了多少个完整图形周期 */
  figureCycles: number
  figureComplete: boolean
  notes: string[]
}

export interface PeakPair {
  index: number
  row1: PeakRow
  row2: PeakRow
  /** 理想峰时刻差 t2 - t1（同周期对应峰） */
  deltaTIdeal: number
  /** 由理想峰时刻反推的归一化相位差 φ2−φ1 */
  deltaPhiFromTime: number
  /** 样点峰时刻差（两路都检出样点峰时） */
  sampleDeltaT: number | null
  /** 由样点峰测得的相位差 */
  measuredDeltaDeg: number | null
  pairReliable: boolean
}

export interface InterceptPoint {
  u: number
  v: number
}

export interface GeometryMeasure {
  /** 由 x=DC1 中心线截距算出的 |sin Δφ| */
  ratioY: number | null
  /** 由 y=DC2 中心线截距算出的 |sin Δφ| */
  ratioX: number | null
  /** 截距法得到的相位差绝对值（度，0..90） */
  phiAbsY: number | null
  phiAbsX: number | null
  phiAbs: number | null
  /** 沿时间方向的有向面积符号：+1 表示顺时针（对应 sinΔφ>0） */
  orientationSign: number | null
  yCrossings: InterceptPoint[]
  xCrossings: InterceptPoint[]
}

export type Confidence = 'high' | 'low' | 'none'

export interface PhaseReading {
  applicable: boolean
  blockedReasons: string[]
  sameFrequency: boolean
  amp1Ok: boolean
  amp2Ok: boolean
  f1: number
  f2: number
  period: number | null
  /** 设定的相位差 φ2 − φ1，归一化到 (-180,180] */
  idealDeltaDeg: number
  /** 未经归一化的设定差值 */
  rawDeltaDeg: number
  leaderChannel: 1 | 2 | 0
  leaderText: string
  pairs: PeakPair[]
  /** 样点峰法的中位读数 */
  measuredDeltaDeg: number | null
  measuredSpreadDeg: number | null
  sampleConfidence: Confidence
  geometry: GeometryMeasure | null
  coverageEnough: boolean
  notes: string[]
}

export interface LabAnalysis {
  audits: [ChannelAudit, ChannelAudit]
  coverage: CoverageInfo
  phase: PhaseReading
}

/** 统计过零截距（用于课本椭圆截距法），在相邻样点间线性插值 */
function centerCrossings(u: Float64Array, v: Float64Array): InterceptPoint[] {
  const out: InterceptPoint[] = []
  for (let i = 0; i < u.length - 1; i++) {
    const ua = u[i]
    const ub = u[i + 1]
    const crosses = ua === 0 || (ua < 0 !== ub < 0)
    if (!crosses) continue
    const alpha = ua === 0 ? 0 : ua / (ua - ub)
    const uc = ua + alpha * (ub - ua)
    const vc = v[i] + alpha * (v[i + 1] - v[i])
    out.push({ u: uc, v: vc })
  }
  return out
}

function averageAbs(values: number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((a, b) => a + Math.abs(b), 0) / values.length
}

/** 椭圆截距几何测量（基于高密度理想轨迹） */
export function measureGeometry(p: LabParams, tr: DenseTrace, figureComplete: boolean): GeometryMeasure {
  const u = new Float64Array(tr.n)
  const v = new Float64Array(tr.n)
  for (let i = 0; i < tr.n; i++) {
    u[i] = tr.y1[i] - p.ch1.offset
    v[i] = tr.y2[i] - p.ch2.offset
  }
  const yCross = centerCrossings(u, v) // x 过中心 → 量 y 截距
  const xCross = centerCrossings(v, u).map((q) => ({ u: q.v, v: q.u })) // y 过中心 → 量 x 截距
  const dv = yCross.map((q) => q.v)
  const du = xCross.map((q) => q.u)
  const dvMean = averageAbs(dv)
  const duMean = averageAbs(du)
  const ratioY = p.ch2.amplitude > 1e-9 && dvMean != null ? Math.min(1, dvMean / p.ch2.amplitude) : null
  const ratioX = p.ch1.amplitude > 1e-9 && duMean != null ? Math.min(1, duMean / p.ch1.amplitude) : null
  const phiAbsY = ratioY == null ? null : Math.asin(ratioY) / DEG
  const phiAbsX = ratioX == null ? null : Math.asin(ratioX) / DEG
  const phiAbs = phiAbsY != null && phiAbsX != null ? (phiAbsY + phiAbsX) / 2 : (phiAbsY ?? phiAbsX)
  // 有向面积符号（平移不变）
  let area2 = 0
  for (let i = 0; i < tr.n - 1; i++) {
    area2 += tr.y1[i] * tr.y2[i + 1] - tr.y1[i + 1] * tr.y2[i]
  }
  // 推导：有向面积符号 = -sign(sin Δφ)
  const orientationSign = figureComplete && Math.abs(area2) > 1e-9 ? (area2 < 0 ? 1 : -1) : null
  return { ratioY, ratioX, phiAbsY, phiAbsX, phiAbs, orientationSign, yCrossings: yCross, xCrossings: xCross }
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** 总分析入口：采样审计 + 覆盖诊断 + 相位差复查 */
export function analyzeLab(p: LabParams, s: SamplingConfig, ss: SampleSet, tr: DenseTrace): LabAnalysis {
  const a1 = p.ch1.amplitude
  const a2 = p.ch2.amplitude
  const f1 = p.ch1.frequency
  const f2 = p.ch2.frequency
  const amp1Ok = a1 > 1e-9
  const amp2Ok = a2 > 1e-9
  const sameFrequency = Math.abs(f1 - f2) < 1e-9

  const audits: [ChannelAudit, ChannelAudit] = [
    auditChannel(1, p.ch1, ss.y1, ss.dt, ss.duration),
    auditChannel(2, p.ch2, ss.y2, ss.dt, ss.duration),
  ]

  const ratio = sameFrequency ? { a: 1, b: 1, commonPeriod: 1 / f1, error: 0 } : rationalRatio(f1, f2)
  const figurePeriod = sameFrequency ? 1 / f1 : ratio?.commonPeriod ?? null
  const figureCycles = figurePeriod != null ? ss.duration / figurePeriod : NaN
  const figureComplete = figurePeriod != null && ss.duration + 1e-9 >= figurePeriod

  const coverageNotes: string[] = []
  if (figurePeriod != null && !figureComplete) {
    coverageNotes.push(
      `显示时长 ${ss.duration.toFixed(2)} s 不足一个完整图形周期 ${figurePeriod.toFixed(3)} s（覆盖 ${(figureCycles * 100).toFixed(0)}%），李萨如轨迹还没走完一圈。`,
    )
  }
  for (const au of audits) {
    const meta = au.channel
    if (au.samplesPerCycle < 8) {
      coverageNotes.push(
        `CH${meta} 每周期只有 ${au.samplesPerCycle.toFixed(1)} 个样点（建议不少于 8），采样折线会明显偏离正弦。`,
      )
    }
    if (Math.abs(au.samplesPerCycle - Math.round(au.samplesPerCycle)) > 1e-6) {
      coverageNotes.push(
        `CH${meta} 每周期 ${au.samplesPerCycle.toFixed(2)} 个样点不是整数：采样网格与周期不对齐，各圈的样点峰位置会逐圈漂移、峰读数在刻度间跳变，通常经过若干整圈后重新对齐。`,
      )
    }
    if (au.missedCount > 0) {
      coverageNotes.push(`CH${meta} 有 ${au.missedCount} 个理想峰在样点序列中找不到邻近的局部峰（漏掉了峰，图上以红叉标出）。`)
    }
    if (au.weakCount > 0) {
      coverageNotes.push(`CH${meta} 有 ${au.weakCount} 个峰的样点读数比理想峰值低超过振幅的 10%（峰被采样低估）。`)
    }
  }
  if (!sameFrequency && ratio) {
    coverageNotes.push(`频率比约为 f1:f2 = ${ratio.a}:${ratio.b}，完整李萨如图需要 ${ratio.commonPeriod.toFixed(2)} s 才闭合。`)
  } else if (!sameFrequency) {
    coverageNotes.push(`频率比 ${f1.toFixed(2)}:${f2.toFixed(2)} 不是小整数比，窗口内图形不会稳定闭合。`)
  }

  // ---- 相位差复查 ----
  const blockedReasons: string[] = []
  if (!amp1Ok) {
    blockedReasons.push(
      a2 > 1e-9
        ? '通道 1 振幅为 0：x1 恒等于直流偏置，XY 图退化为一条竖直直线，通道 1 没有峰，相位差无定义。'
        : '两路振幅都为 0：XY 图只是一个点，相位差无定义。',
    )
  }
  if (!amp2Ok) {
    blockedReasons.push(
      a1 > 1e-9
        ? '通道 2 振幅为 0：x2 恒等于直流偏置，XY 图退化为一条水平直线，通道 2 没有峰，相位差无定义。'
        : '两路振幅都为 0：XY 图只是一个点，相位差无定义。',
    )
  }
  if (!sameFrequency) {
    blockedReasons.push(
      `两路频率不同（CH1 ${f1.toFixed(2)} Hz / CH2 ${f2.toFixed(2)} Hz）：相对相位以 ${(f2 - f1).toFixed(2)} Hz 持续漂移，李萨如图不断变化，不存在固定的相位差读数。`,
    )
  }

  const rawDeltaDeg = p.ch2.phaseDeg - p.ch1.phaseDeg
  const idealDeltaDeg = normDeg(rawDeltaDeg)
  const period = sameFrequency ? 1 / f1 : null
  const pairs: PeakPair[] = []
  let leaderChannel: 1 | 2 | 0 = 0
  let leaderText = ''
  const phaseNotes: string[] = []

  if (applicable(sameFrequency, amp1Ok, amp2Ok) && period != null) {
    const predictedDT = (-period * idealDeltaDeg) / 360 // t2 - t1 的对应峰时刻差
    const used2 = new Set<number>()
    audits[0].rows.forEach((r1, idx) => {
      const targetT2 = r1.idealT + predictedDT
      let best2: PeakRow | null = null
      let bestD = Infinity
      audits[1].rows.forEach((r2) => {
        if (used2.has(r2.idealK)) return
        const d = Math.abs(r2.idealT - targetT2)
        if (d < bestD) {
          bestD = d
          best2 = r2
        }
      })
      if (!best2 || bestD > period * 0.5 + 1e-9) return
      used2.add((best2 as PeakRow).idealK)
      const r2 = best2 as PeakRow
      const deltaTIdeal = r2.idealT - r1.idealT
      const deltaPhiFromTime = normDeg((-360 * deltaTIdeal) / period)
      let sampleDeltaT: number | null = null
      let measuredDeltaDeg: number | null = null
      let pairReliable = false
      if (r1.sampledPeak && r2.sampledPeak) {
        sampleDeltaT = r2.sampledPeak.t - r1.sampledPeak.t
        measuredDeltaDeg = normDeg((-360 * sampleDeltaT) / period)
        pairReliable = r1.status === 'ok' && r2.status === 'ok'
      }
      pairs.push({ index: idx + 1, row1: r1, row2: r2, deltaTIdeal, deltaPhiFromTime, sampleDeltaT, measuredDeltaDeg, pairReliable })
    })

    if (Math.abs(idealDeltaDeg) < 0.5) {
      leaderChannel = 0
      leaderText = '两路相位几乎相同（Δφ≈0°），对应峰几乎同时到达，图形应接近一条斜率为正的直线。'
    } else if (Math.abs(Math.abs(idealDeltaDeg) - 180) < 0.5) {
      leaderChannel = idealDeltaDeg > 0 ? 2 : 1
      leaderText = `两路反相（Δφ≈±180°），峰相差半个周期到达，图形接近斜率为负的直线。`
    } else if (idealDeltaDeg > 0) {
      leaderChannel = 2
      const leadMs = Math.round(Math.abs(predictedDT) * 1000)
      leaderText = `Δφ = φ₂−φ₁ = ${idealDeltaDeg.toFixed(1)}° > 0：通道 2 的初始相位超前，通道 2 先到峰——同一对峰 t₂ 比 t₁ 早约 ${leadMs} ms（T = ${period.toFixed(3)} s，Δt = −T·Δφ/360）。`
    } else {
      leaderChannel = 1
      const leadMs = Math.round(Math.abs(predictedDT) * 1000)
      leaderText = `Δφ = φ₂−φ₁ = ${idealDeltaDeg.toFixed(1)}° < 0：通道 1 的初始相位超前，通道 1 先到峰——同一对峰 t₁ 比 t₂ 早约 ${leadMs} ms（T = ${period.toFixed(3)} s，Δt = −T·Δφ/360）。`
    }

    const measured = pairs.map((q) => q.measuredDeltaDeg).filter((v): v is number => v != null)
    const med = median(measured)
    let spread: number | null = null
    if (med != null && measured.length > 1) {
      // 圆周意义下的离散（简单用与中位的绝对差）
      spread = median(measured.map((v) => Math.abs(normDeg(v - med))))
    }
    let sampleConfidence: Confidence = 'none'
    if (med != null) {
      const missed = audits[0].missedCount + audits[1].missedCount
      const weak = audits[0].weakCount + audits[1].weakCount
      const sppMin = Math.min(audits[0].samplesPerCycle, audits[1].samplesPerCycle)
      sampleConfidence = missed === 0 && weak === 0 && sppMin >= 8 ? 'high' : 'low'
      if (sampleConfidence === 'low') {
        phaseNotes.push('样点峰法读数受采样间距影响：粗采样下峰位/峰幅会跳变，请以理想峰时刻复查值和椭圆截距法为准。')
      }
    }
    if (!figureComplete) phaseNotes.push('窗口未覆盖完整周期，峰对数量不足，读数应在加大显示时间（至少 1 个周期）后复查。')

    return {
      audits,
      coverage: {
        duration: ss.duration,
        dt: ss.dt,
        count: ss.count,
        cycles1: audits[0].cycles,
        cycles2: audits[1].cycles,
        spp1: audits[0].samplesPerCycle,
        spp2: audits[1].samplesPerCycle,
        sameFrequency,
        frequencyDelta: f2 - f1,
        ratio,
        figurePeriod,
        figureCycles: Number.isFinite(figureCycles) ? figureCycles : NaN,
        figureComplete,
        notes: coverageNotes,
      },
      phase: {
        applicable: true,
        blockedReasons: [],
        sameFrequency,
        amp1Ok,
        amp2Ok,
        f1,
        f2,
        period,
        idealDeltaDeg,
        rawDeltaDeg,
        leaderChannel,
        leaderText,
        pairs,
        measuredDeltaDeg: med,
        measuredSpreadDeg: spread,
        sampleConfidence,
        geometry: measureGeometry(p, tr, figureComplete),
        coverageEnough: figureComplete,
        notes: phaseNotes,
      },
    }
  }

  return {
    audits,
    coverage: {
      duration: ss.duration,
      dt: ss.dt,
      count: ss.count,
      cycles1: audits[0].cycles,
      cycles2: audits[1].cycles,
      spp1: audits[0].samplesPerCycle,
      spp2: audits[1].samplesPerCycle,
      sameFrequency,
      frequencyDelta: f2 - f1,
      ratio,
      figurePeriod,
      figureCycles: Number.isFinite(figureCycles) ? figureCycles : NaN,
      figureComplete,
      notes: coverageNotes,
    },
    phase: {
      applicable: false,
      blockedReasons,
      sameFrequency,
      amp1Ok,
      amp2Ok,
      f1,
      f2,
      period: null,
      idealDeltaDeg: normDeg(rawDeltaDeg),
      rawDeltaDeg,
      leaderChannel: 0,
      leaderText: '',
      pairs: [],
      measuredDeltaDeg: null,
      measuredSpreadDeg: null,
      sampleConfidence: 'none',
      geometry: null,
      coverageEnough: figureComplete,
      notes: [],
    },
  }
}

function applicable(sameFrequency: boolean, amp1Ok: boolean, amp2Ok: boolean): boolean {
  return sameFrequency && amp1Ok && amp2Ok
}

/** 把秒格式化为 ms / s 的可读字符串 */
export function formatTime(sec: number, digits = 3): string {
  if (Math.abs(sec) < 1) return `${(sec * 1000).toFixed(Math.max(0, digits - 1))} ms`
  return `${sec.toFixed(digits)} s`
}

export function formatNum(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '—'
  const abs = Math.abs(v)
  if (abs !== 0 && (abs < 0.01 || abs >= 10000)) return v.toExponential(2)
  return v.toFixed(digits)
}
