import { describe, expect, it } from 'vitest'
import {
  analyzeLab,
  auditChannel,
  buildDenseTrace,
  buildSampleSet,
  detectSamplePeaks,
  idealPeaks,
  measureGeometry,
  normDeg,
  peakTime,
  rationalRatio,
  signalAt,
} from './signal'
import { PRESETS } from './presets'
import { buildExportPayload } from './export'
import type { LabParams, SamplingConfig } from './types'

const sameFreq90: LabParams = {
  ch1: { amplitude: 1, phaseDeg: 0, offset: 0, frequency: 1 },
  ch2: { amplitude: 1, phaseDeg: 90, offset: 0, frequency: 1 },
}
const win2: SamplingConfig = { dt: 0.01, windowSec: 2 }

describe('基础相位与信号', () => {
  it('normDeg 归一化到 (-180, 180]', () => {
    expect(normDeg(90)).toBe(90)
    expect(normDeg(270)).toBe(-90)
    expect(normDeg(-90)).toBe(-90)
    expect(normDeg(360)).toBe(0)
    expect(normDeg(450)).toBe(90)
    expect(normDeg(-450)).toBe(-90)
  })

  it('信号值与峰时刻公式正确', () => {
    const ch = { amplitude: 2, phaseDeg: 90, offset: 0.5, frequency: 1 }
    expect(signalAt(ch, 0)).toBeCloseTo(2.5, 10) // sin(90°)=1
    expect(peakTime(ch, 0)).toBeCloseTo(0, 10) // φ=90 时 k=0 峰恰在 t=0
    expect(peakTime(ch, 1)).toBeCloseTo(1, 10)
    const peaks = idealPeaks({ amplitude: 1, phaseDeg: 0, offset: 0, frequency: 1 }, 2)
    expect(peaks.map((p) => p.t)).toEqual([0.25, 1.25])
  })

  it('采样集首尾包含且数量正确', () => {
    const ss = buildSampleSet(sameFreq90, { dt: 0.1, windowSec: 1 })
    expect(ss.count).toBe(11) // 10 个间隔 + 1
    expect(ss.duration).toBeCloseTo(1, 10)
    expect(ss.t[0]).toBe(0)
    expect(ss.t[ss.count - 1]).toBeCloseTo(1, 10)
    expect(ss.y1[2]).toBeCloseTo(Math.sin(2 * Math.PI * 0.2), 10)
  })
})

describe('同频相位差复查', () => {
  it('Δφ=+90° 时 CH2 先到峰，峰对时刻差与读数一致', () => {
    const ss = buildSampleSet(sameFreq90, win2)
    const tr = buildDenseTrace(sameFreq90, ss.duration)
    const an = analyzeLab(sameFreq90, win2, ss, tr)
    expect(an.phase.applicable).toBe(true)
    expect(an.phase.idealDeltaDeg).toBe(90)
    expect(an.phase.leaderChannel).toBe(2)
    expect(an.phase.period).toBeCloseTo(1, 10)
    expect(an.phase.pairs.length).toBeGreaterThanOrEqual(2)
    const first = an.phase.pairs[0]
    expect(first.row1.idealT).toBeCloseTo(0.25, 6)
    expect(first.row2.idealT).toBeCloseTo(0, 6)
    expect(first.deltaTIdeal).toBeCloseTo(-0.25, 6)
    expect(first.deltaPhiFromTime).toBeCloseTo(90, 6)
    // 截距法应给出约 90°（高密度轨迹 + 线性截距插值）
    expect(an.phase.geometry?.phiAbs).toBeCloseTo(90, 0)
    expect(an.phase.geometry?.ratioY).toBeCloseTo(1, 2)
  })

  it('Δφ=-90°（φ2=270）时 CH1 先到峰', () => {
    const p: LabParams = {
      ch1: { amplitude: 1, phaseDeg: 0, offset: 0, frequency: 1 },
      ch2: { amplitude: 1, phaseDeg: 270, offset: 0, frequency: 1 },
    }
    const ss = buildSampleSet(p, win2)
    const tr = buildDenseTrace(p, ss.duration)
    const an = analyzeLab(p, win2, ss, tr)
    expect(an.phase.idealDeltaDeg).toBe(-90)
    expect(an.phase.leaderChannel).toBe(1)
    const first = an.phase.pairs[0]
    expect(first.deltaTIdeal).toBeCloseTo(0.25, 6)
    expect(first.deltaPhiFromTime).toBeCloseTo(-90, 6)
  })

  it('小相位差 6° 的近直线样例读数仍准确', () => {
    const preset = PRESETS[0]
    const ss = buildSampleSet(preset.params, preset.sampling)
    const tr = buildDenseTrace(preset.params, ss.duration)
    const an = analyzeLab(preset.params, preset.sampling, ss, tr)
    expect(an.phase.applicable).toBe(true)
    expect(Math.abs(an.phase.idealDeltaDeg - 6)).toBeLessThan(1e-9)
    expect(an.phase.geometry?.phiAbs).toBeGreaterThan(4)
    expect(an.phase.geometry?.phiAbs).toBeLessThan(8)
  })
})

describe('不适用条件', () => {
  it('一路振幅为 0 时读数不适用并说明原因', () => {
    const p: LabParams = {
      ch1: { amplitude: 0, phaseDeg: 30, offset: 0.2, frequency: 1 },
      ch2: { amplitude: 1, phaseDeg: 60, offset: 0, frequency: 1 },
    }
    const ss = buildSampleSet(p, win2)
    const tr = buildDenseTrace(p, ss.duration)
    const an = analyzeLab(p, win2, ss, tr)
    expect(an.phase.applicable).toBe(false)
    expect(an.phase.blockedReasons.some((r) => r.includes('振幅为 0'))).toBe(true)
  })

  it('频率不同时读数不适用并给出漂移信息', () => {
    const preset = PRESETS[2]
    const ss = buildSampleSet(preset.params, preset.sampling)
    const tr = buildDenseTrace(preset.params, ss.duration)
    const an = analyzeLab(preset.params, preset.sampling, ss, tr)
    expect(an.phase.applicable).toBe(false)
    expect(an.phase.blockedReasons.some((r) => r.includes('频率不同'))).toBe(true)
    expect(an.coverage.ratio).toMatchObject({ a: 1, b: 2 })
    expect(an.coverage.figurePeriod).toBeCloseTo(1, 6)
  })
})

describe('采样诊断与漏峰', () => {
  it('粗采样（每周期约 1.4 点）能检出真正漏掉的峰', () => {
    const ch = { amplitude: 1, phaseDeg: 0, offset: 0, frequency: 1 }
    const dt = 0.7
    const duration = 2.8
    const n = Math.round(duration / dt) + 1
    const y = new Float64Array(n)
    const t = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      t[i] = i * dt
      y[i] = signalAt(ch, t[i])
    }
    const peaks = detectSamplePeaks(y, dt)
    expect(peaks.length).toBeGreaterThan(0)
    const audit = auditChannel(1, ch, y, dt, duration)
    expect(audit.missedCount + audit.weakCount).toBeGreaterThan(0)
    // 2.25 s 的理想峰附近没有样点局部峰（最近样点峰在 1.4 s，相距 0.85 > dt）
    const row225 = audit.rows.find((r) => Math.abs(r.idealT - 2.25) < 1e-6)
    expect(row225?.status).toBe('missed')
  })

  it('非整数样点/周期会产生漂移提示，tick 样例的样点测相明显跳变且低可信', () => {
    const preset = PRESETS[1]
    const ss = buildSampleSet(preset.params, preset.sampling)
    const tr = buildDenseTrace(preset.params, ss.duration)
    const an = analyzeLab(preset.params, preset.sampling, ss, tr)
    expect(an.coverage.spp1).toBeCloseTo(6.667, 2)
    expect(an.coverage.notes.some((n) => n.includes('不是整数'))).toBe(true)
    expect(an.phase.sampleConfidence).toBe('low')
    // 粗采样下各峰对的样点峰时刻被量化，测得相位在 54°/108° 间跳，
    // 中位读数偏离设定 85°（这正是“整圈附近才跳刻度”要展示的现象）
    const measured = an.phase.pairs.map((p) => p.measuredDeltaDeg).filter((v): v is number => v != null)
    expect(measured.length).toBeGreaterThanOrEqual(2)
    expect(new Set(measured.map((v) => Math.round(v))).size).toBeGreaterThan(1)
    expect(Math.abs((an.phase.measuredDeltaDeg ?? 0) - 85)).toBeGreaterThan(10)
    // 审计表确实记录了峰幅低估（CH2 第三峰样点值 0.921 vs 理想 1，损失约 0.079）
    const lossyRows = an.audits.flatMap((a) => a.rows.filter((r) => r.amplitudeLoss > 0.05))
    expect(lossyRows.length).toBeGreaterThan(0)
    expect(Math.max(...lossyRows.map((r) => r.amplitudeLoss))).toBeGreaterThan(0.05)
  })

  it('窗口不足一个周期时标记未走完', () => {
    const p = sameFreq90
    const s: SamplingConfig = { dt: 0.01, windowSec: 0.6 }
    const ss = buildSampleSet(p, s)
    const tr = buildDenseTrace(p, ss.duration)
    const an = analyzeLab(p, s, ss, tr)
    expect(an.coverage.figureComplete).toBe(false)
    expect(an.coverage.notes.some((n) => n.includes('没走完'))).toBe(true)
    expect(an.phase.coverageEnough).toBe(false)
  })
})

describe('几何与有理比', () => {
  it('rationalRatio 识别 1:2 与 2:3', () => {
    expect(rationalRatio(1, 2)).toMatchObject({ a: 1, b: 2 })
    expect(rationalRatio(1.5, 1)).toMatchObject({ a: 3, b: 2 })
    expect(rationalRatio(1, 1)).toMatchObject({ a: 1, b: 1 })
  })

  it('截距测量在带直流偏移时仍以中心为基准', () => {
    const p: LabParams = {
      ch1: { amplitude: 1, phaseDeg: 0, offset: 0.3, frequency: 1 },
      ch2: { amplitude: 0.8, phaseDeg: 60, offset: -0.2, frequency: 1 },
    }
    const ss = buildSampleSet(p, win2)
    const tr = buildDenseTrace(p, ss.duration)
    const geo = measureGeometry(p, tr, true)
    expect(geo.phiAbs).toBeCloseTo(60, 1)
    // y 截距相对 DC2 的比值应等于 sin60
    expect(geo.ratioY).toBeCloseTo(Math.sin(Math.PI / 3), 2)
  })
})

describe('导出载荷', () => {
  it('包含参数、采样与相位读数，样例可序列化', () => {
    for (const preset of PRESETS) {
      const ss = buildSampleSet(preset.params, preset.sampling)
      const tr = buildDenseTrace(preset.params, ss.duration)
      const an = analyzeLab(preset.params, preset.sampling, ss, tr)
      const payload = buildExportPayload(preset.params, preset.sampling, an)
      const json = JSON.stringify(payload)
      expect(json.length).toBeGreaterThan(1000)
      expect(payload.samples.length).toBe(ss.count)
      expect(payload.parameters.channel1.frequencyHz).toBe(preset.params.ch1.frequency)
      const parsed = JSON.parse(json)
      expect(parsed.samples[0]).toHaveProperty('ch1SampleVolts')
      expect(parsed.samples.at(-1).tSeconds).toBeCloseTo(ss.duration, 6)
    }
  })
})
