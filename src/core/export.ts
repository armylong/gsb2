// 当前窗口采样与参数的下载（JSON / CSV），全部在浏览器本地完成。
import type { LabParams, SamplingConfig } from './types'
import { buildSampleSet, type LabAnalysis } from './signal'

export interface ExportPayload {
  app: string
  schemaVersion: number
  exportedAt: string
  note: string
  window: {
    targetDisplaySeconds: number
    dtSeconds: number
    durationSeconds: number
    sampleCount: number
    timeRangeSeconds: [number, number]
  }
  parameters: {
    channel1: Record<string, number | string>
    channel2: Record<string, number | string>
    expression: string
  }
  phaseReading: {
    applicable: boolean
    deltaPhiDegrees: number | null
    idealDeltaPhiDegrees: number
    measuredFromSamplesDegrees: number | null
    sampleConfidence: string
    blockedReasons: string[]
  }
  samples: Array<{
    index: number
    tSeconds: number
    ch1SampleVolts: number
    ch2SampleVolts: number
    ch1IdealVolts: number
    ch2IdealVolts: number
  }>
}

export function buildExportPayload(params: LabParams, sampling: SamplingConfig, analysis: LabAnalysis): ExportPayload {
  const ss = buildSampleSet(params, sampling)
  const ph = analysis.phase
  return {
    app: 'lissajous-phase-lab',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    note: '本地生成的练习信号采样；ch*SampleVolts 为按 dt 采样的值，ch*IdealVolts 为同一时刻理想连续正弦值。',
    window: {
      targetDisplaySeconds: sampling.windowSec,
      dtSeconds: sampling.dt,
      durationSeconds: ss.duration,
      sampleCount: ss.count,
      timeRangeSeconds: [0, ss.duration],
    },
    parameters: {
      channel1: {
        amplitudeVolts: params.ch1.amplitude,
        phaseDegrees: params.ch1.phaseDeg,
        dcOffsetVolts: params.ch1.offset,
        frequencyHz: params.ch1.frequency,
      },
      channel2: {
        amplitudeVolts: params.ch2.amplitude,
        phaseDegrees: params.ch2.phaseDeg,
        dcOffsetVolts: params.ch2.offset,
        frequencyHz: params.ch2.frequency,
      },
      expression: 'u_i(t) = dcOffset_i + amplitude_i * sin(2*pi*frequency_i*t + phaseDegrees_i*pi/180)',
    },
    phaseReading: {
      applicable: ph.applicable,
      deltaPhiDegrees: ph.applicable ? ph.idealDeltaDeg : null,
      idealDeltaPhiDegrees: ph.idealDeltaDeg,
      measuredFromSamplesDegrees: ph.measuredDeltaDeg,
      sampleConfidence: ph.sampleConfidence,
      blockedReasons: ph.blockedReasons,
    },
    samples: Array.from({ length: ss.count }, (_, i) => ({
      index: i,
      tSeconds: round(ss.t[i], 9),
      ch1SampleVolts: round(ss.y1[i], 9),
      ch2SampleVolts: round(ss.y2[i], 9),
      ch1IdealVolts: round(ss.ideal1[i], 9),
      ch2IdealVolts: round(ss.ideal2[i], 9),
    })),
  }
}

function round(v: number, digits: number): number {
  const m = 10 ** digits
  return Math.round(v * m) / m
}

export function payloadToJson(payload: ExportPayload): string {
  return JSON.stringify(payload, null, 2)
}

export function samplesToCsv(payload: ExportPayload): string {
  const header = 'index,t_s,ch1_sample_V,ch2_sample_V,ch1_ideal_V,ch2_ideal_V'
  const rows = payload.samples.map((r) =>
    [r.index, r.tSeconds, r.ch1SampleVolts, r.ch2SampleVolts, r.ch1IdealVolts, r.ch2IdealVolts].join(','),
  )
  return [header, ...rows].join('\n')
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function timestampSlug(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}
