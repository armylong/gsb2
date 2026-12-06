import { type DeviceModel, simulateReading } from './device'
import type { Sample } from './fit'
import {
  createSamples,
  injectError,
} from './session'
import { findLayout, type LayoutDefinition } from './layout'
import type { Point } from './geometry'

export type DemoPresetId = 'ideal' | 'skew' | 'bad'

export interface DemoPreset {
  id: DemoPresetId
  name: string
  summary: string
  hint: string
  device: DeviceModel
  /** Sensor noise, raw units. */
  sigma: number
  /** Layout used when the preset is loaded. */
  layoutId: string
  /** Sample ids (and offsets) that are deliberately pushed off target. */
  badSamples?: { id: string; dx: number; dy: number }[]
}

export const DEMO_PRESETS: DemoPreset[] = [
  {
    id: 'ideal',
    name: '理想比例',
    summary: '只有均匀缩放与轻微偏移，传感器噪声很小。',
    hint: '先看基准：干净的样本几乎能完全解释屏幕，残差应该只有几个像素。',
    device: { offsetX: 6, offsetY: -4, scale: 1.02, shear: 0, rotationDeg: 0 },
    sigma: 0.6,
    layoutId: 'grid9',
  },
  {
    id: 'skew',
    name: '轻微歪斜',
    summary: '偏移 + 缩放 + 2° 倾斜组合，模拟贴膜或面板批次差异。',
    hint: '再看歪斜：单靠偏移和缩放无法吸收剪切，九点采样能把倾斜也一并算出来。',
    device: { offsetX: 38, offsetY: -26, scale: 0.94, shear: 0.06, rotationDeg: 2 },
    sigma: 1.2,
    layoutId: 'grid9',
  },
  {
    id: 'bad',
    name: '含错误采样',
    summary: '歪斜基础上，B1 和 C3 两个读数被故意点歪一大截。',
    hint: '最后看错误样本：一个坏读数和所有好读数一起参与拟合时，整个矩阵都会被拽偏。',
    device: { offsetX: 38, offsetY: -26, scale: 0.94, shear: 0.06, rotationDeg: 2 },
    sigma: 1.4,
    layoutId: 'grid9',
    badSamples: [
      { id: 'cal-B1', dx: -70, dy: 45 },
      { id: 'cal-C3', dx: 60, dy: -38 },
    ],
  },
]

export function findPreset(id: string): DemoPreset {
  return DEMO_PRESETS.find((p) => p.id === id) ?? DEMO_PRESETS[0]
}

/** Build the calibration samples for a preset deterministically. */
export function presetSamples(preset: DemoPreset): Sample[] {
  const layout = findLayout(preset.layoutId)
  const samples = createSamples({ device: preset.device, sigma: preset.sigma, layout })
  return applyBadSamples(samples, preset)
}

function applyBadSamples(samples: Sample[], preset: DemoPreset): Sample[] {
  const bad = preset.badSamples
  if (!bad || bad.length === 0) return samples
  return samples.map((s) => {
    const entry = bad.find((b) => b.id === s.id)
    return entry ? injectError(s, entry.dx, entry.dy) : s
  })
}

/** Where the test targets would be measured under a device model, without noise. */
export function testTargetsRecorded(
  layout: LayoutDefinition,
  device: DeviceModel,
): { target: Point; raw: Point }[] {
  return layout.testPoints.map((tp) => ({
    target: { ...tp.target },
    raw: simulateReading(device, tp.target),
  }))
}

/** Everything that changes when a preset is loaded. */
export interface PresetState {
  device: DeviceModel
  layoutId: string
  samples: Sample[]
  notes: string
}

export function loadPreset(presetId: string): PresetState {
  const preset = findPreset(presetId)
  return {
    device: { ...preset.device },
    layoutId: preset.layoutId,
    samples: presetSamples(preset),
    notes: `${preset.name}：${preset.summary}`,
  }
}
