// 三个内置练习样例，对应题目要求的三种典型场景。
import type { LabParams, SamplingConfig } from './types'

export interface Preset {
  id: 'line' | 'tick' | 'ratio'
  title: string
  /** 按钮上的一行参数摘要 */
  caption: string
  /** 场景说明（面板/提示里展示） */
  story: string
  params: LabParams
  sampling: SamplingConfig
  /** 载入后探针的目标时刻（秒），会吸附到最近样点 */
  probeTime: number
}

const base = (): LabParams => ({
  ch1: { amplitude: 1, phaseDeg: 0, offset: 0, frequency: 1 },
  ch2: { amplitude: 1, phaseDeg: 0, offset: 0, frequency: 1 },
})

export const DEFAULT_PARAMS: LabParams = {
  ch1: { amplitude: 1.05, phaseDeg: 0, offset: 0.15, frequency: 1 },
  ch2: { amplitude: 0.95, phaseDeg: 52, offset: -0.1, frequency: 1 },
}

export const DEFAULT_SAMPLING: SamplingConfig = { dt: 0.01, windowSec: 2 }

export const PRESETS: Preset[] = [
  {
    id: 'line',
    title: '接近一条直线',
    caption: '同频 · Δφ = 6° · 等幅',
    story:
      '两路同频、等幅、相位差只有 6°：李萨如图是一条很扁的斜椭圆，肉眼几乎就是一条直线。用峰时刻法和椭圆截距法都能复查出这个小相位差；探针在两张图上同步移动。',
    params: {
      ch1: { amplitude: 1, phaseDeg: 0, offset: 0, frequency: 1 },
      ch2: { amplitude: 1, phaseDeg: 6, offset: 0, frequency: 1 },
    },
    sampling: { dt: 0.01, windowSec: 2 },
    probeTime: 0.25,
  },
  {
    id: 'tick',
    title: '整圈附近跳刻度',
    caption: 'Δφ = 85° 近圆 · dt = 150 ms 非整数分划',
    story:
      '相位差 85° 时图形接近一个圆；采样间距 150 ms 对 1 Hz 信号相当于每周期 6.67 个样点（非整数）。样点峰的位置和峰幅会一圈一圈在刻度间跳变，约经过 3 个整圈采样网格才重新对齐——注意观察峰标记、红叉/低估提示和“样点值 vs 理想值”。',
    params: {
      ch1: { amplitude: 1, phaseDeg: 0, offset: 0, frequency: 1 },
      ch2: { amplitude: 1, phaseDeg: 85, offset: 0, frequency: 1 },
    },
    sampling: { dt: 0.15, windowSec: 3 },
    probeTime: 0.3,
  },
  {
    id: 'ratio',
    title: '不同频率',
    caption: 'f₁ : f₂ = 1 : 2',
    story:
      '通道 1 为 1 Hz、通道 2 为 2 Hz：XY 图是经典的 1:2 李萨如双环，1 s 走完整闭合图形。此时两路没有固定相位差，相位读数面板会明确标注“不适用”，并给出相对相位的漂移速度。',
    params: {
      ch1: { amplitude: 1.1, phaseDeg: 0, offset: 0, frequency: 1 },
      ch2: { amplitude: 0.9, phaseDeg: 0, offset: 0, frequency: 2 },
    },
    sampling: { dt: 0.01, windowSec: 2 },
    probeTime: 0.25,
  },
]

export function getPreset(id: string | null): Preset | undefined {
  return PRESETS.find((p) => p.id === id)
}
