// 样例数据生成：页面内生成「共同参考时间」与两块走速不同的虚拟钟，
// 并注入校准点之外的读数、漏报、重复报等现象。

import type { CalibGroup, RawEvent, SampleConfig } from './types'
import { uid } from './util'

/** 样例时间轴的参考锚点：当天 09:00:00（秒）。 */
export const REF_ANCHOR = 9 * 3600
/** 参考时间轴显示范围 08:40 – 12:20。 */
export const DEFAULT_DOMAIN: [number, number] = [8 * 3600 + 40 * 60, 12 * 3600 + 20 * 60]
/** 第二次对时（活动结束前后）：12:00:00。 */
export const SECOND_CALIB_REF = 12 * 3600

export const DEFAULT_CONFIG: SampleConfig = {
  seed: 49003,
  // 钟 A 走快：每参考秒走 1.0045 个钟面秒（约每天快 389 秒），开局还快 12 秒
  rateA: 1.0045,
  offsetA: 12,
  // 钟 B 走慢：每参考秒走 0.9962 个钟面秒（约每天慢 328 秒），开局还慢 18 秒
  rateB: 0.9962,
  offsetB: -18,
  injectMissA: true,
  injectMissB: true,
  injectDupA: true,
  injectDupB: true,
  jitter: 0.6,
}

/**
 * 虚拟钟读数模型。
 * 参考时刻 refSec（当天秒）对应的某块练习钟盘面读数：
 *   reading = 09:00:00 + offset + rate * (refSec - 09:00:00)
 */
export function virtualReading(refSec: number, rate: number, offset: number): number {
  return REF_ANCHOR + offset + rate * (refSec - REF_ANCHOR)
}

/** 确定性伪随机（同 seed 生成同样的样例）。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 22 个物理信号的真实参考时刻（当天秒），首尾两条在校准范围之外。 */
const TRUE_TIMES: number[] = [
  8 * 3600 + 52 * 60 + 10, // 00 08:52:10 校准前（校外）
  9 * 3600 + 6 * 60 + 15, // 01 09:06:15
  9 * 3600 + 12 * 60 + 40, // 02 09:12:40
  9 * 3600 + 19 * 60 + 5, // 03 09:19:05
  9 * 3600 + 27 * 60 + 50, // 04 09:27:50  钟B 漏报
  9 * 3600 + 35 * 60 + 20, // 05 09:35:20
  9 * 3600 + 44 * 60 + 10, // 06 09:44:10
  9 * 3600 + 52 * 60 + 35, // 07 09:52:35
  10 * 3600 + 1 * 60, // 08 10:01:00
  10 * 3600 + 9 * 60 + 45, // 09 10:09:45  钟A 重复报
  10 * 3600 + 18 * 60 + 20, // 10 10:18:20
  10 * 3600 + 27 * 60 + 5, // 11 10:27:05
  10 * 3600 + 36 * 60 + 40, // 12 10:36:40  钟A 漏报
  10 * 3600 + 45 * 60 + 15, // 13 10:45:15  钟B 重复报
  10 * 3600 + 54 * 60 + 50, // 14 10:54:50
  11 * 3600 + 3 * 60 + 25, // 15 11:03:25
  11 * 3600 + 12 * 60 + 10, // 16 11:12:10
  11 * 3600 + 21 * 60 + 35, // 17 11:21:35  钟B 漏报
  11 * 3600 + 30 * 60, // 18 11:30:00
  11 * 3600 + 39 * 60 + 25, // 19 11:39:25
  11 * 3600 + 48 * 60 + 10, // 20 11:48:10
  12 * 3600 + 7 * 60 + 40, // 21 12:07:40 校准后（校外）
]

const MISS_B_INDEX = [4, 17]
const MISS_A_INDEX = [12]
const DUP_A_INDEX = 9
const DUP_B_INDEX = 13

export interface GeneratedSample {
  config: SampleConfig
  domain: [number, number]
  groups: CalibGroup[]
  events: RawEvent[]
  sampleNotes: string[]
}

function hms(sec: number): string {
  const s = Math.round(sec)
  const p = (n: number) => n.toString().padStart(2, '0')
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`
}

export function generateSample(input?: Partial<SampleConfig>): GeneratedSample {
  const config: SampleConfig = { ...DEFAULT_CONFIG, ...input }
  const rand = mulberry32(config.seed * 7919 + 13)
  const notes: string[] = []

  // ---- 两次对时（活动开始前 / 结束后各一次），读数按整秒记录 ----
  const groups: CalibGroup[] = [
    {
      id: uid('cg'),
      refTime: REF_ANCHOR,
      aReading: Math.round(virtualReading(REF_ANCHOR, config.rateA, config.offsetA)),
      bReading: Math.round(virtualReading(REF_ANCHOR, config.rateB, config.offsetB)),
      note: '活动开始前对时',
    },
    {
      id: uid('cg'),
      refTime: SECOND_CALIB_REF,
      aReading: Math.round(virtualReading(SECOND_CALIB_REF, config.rateA, config.offsetA)),
      bReading: Math.round(virtualReading(SECOND_CALIB_REF, config.rateB, config.offsetB)),
      note: '活动结束后对时',
    },
  ]

  const events: RawEvent[] = []
  const seq = { A: 0, B: 0 }
  const addEvent = (clock: 'A' | 'B', reading: number, tag?: RawEvent['sampleTag'], note?: string) => {
    seq[clock] += 1
    events.push({
      id: uid(`e${clock}`),
      clock,
      reading: Math.round(reading * 10) / 10,
      seq: seq[clock],
      sampleTag: tag,
      note,
    })
  }

  for (let i = 0; i < TRUE_TIMES.length; i++) {
    const t = TRUE_TIMES[i]
    const outsideTag: RawEvent['sampleTag'] | undefined = i === 0 ? 'early-out' : i === TRUE_TIMES.length - 1 ? 'late-out' : undefined
    const jitter = () => (rand() * 2 - 1) * config.jitter

    // 钟 A
    const aMissing = config.injectMissA && MISS_A_INDEX.includes(i)
    if (!aMissing) {
      const aReading = virtualReading(t, config.rateA, config.offsetA) + jitter()
      addEvent('A', aReading, outsideTag)
      if (config.injectDupA && DUP_A_INDEX === i) {
        addEvent('A', aReading + 1.7 + jitter() * 0.4, 'duplicate', '样例注入：同一信号的重复上报')
        notes.push(`钟 A 在 ${hms(t)} 附近重复上报 1 次（两条读数相差约 1.7s）`)
      }
      if (outsideTag) notes.push(`钟 A 在校准范围之外有 1 条读数（${hms(t)} 前后的信号）`)
    } else {
      notes.push(`钟 A 漏报 ${hms(t)} 附近的 1 条信号`)
    }

    // 钟 B
    const bMissing = config.injectMissB && MISS_B_INDEX.includes(i)
    if (!bMissing) {
      const bReading = virtualReading(t, config.rateB, config.offsetB) + jitter()
      addEvent('B', bReading, outsideTag)
      if (config.injectDupB && DUP_B_INDEX === i) {
        addEvent('B', bReading + 2.3 + jitter() * 0.4, 'duplicate', '样例注入：同一信号的重复上报')
        notes.push(`钟 B 在 ${hms(t)} 附近重复上报 1 次（两条读数相差约 2.3s）`)
      }
      if (outsideTag) notes.push(`钟 B 在校准范围之外有 1 条读数（${hms(t)} 前后的信号）`)
    } else {
      notes.push(`钟 B 漏报 ${hms(t)} 附近的 1 条信号`)
    }
  }

  notes.unshift(
    `参考时间轴 08:40–12:20；钟 A 走速 ×${config.rateA.toFixed(4)}（${driftText(config.rateA)}），钟 B 走速 ×${config.rateB.toFixed(4)}（${driftText(config.rateB)}）`,
    `对时组 2 组（09:00 与 12:00）；共生成 ${events.length} 条原始信号`,
  )

  return { config, domain: [...DEFAULT_DOMAIN] as [number, number], groups, events, sampleNotes: notes }
}

export function driftText(rate: number): string {
  const d = (rate - 1) * 86400
  if (Math.abs(d) < 1) return '基本准点'
  return d > 0 ? `每天快约 ${Math.round(d)} 秒` : `每天慢约 ${Math.round(-d)} 秒`
}
