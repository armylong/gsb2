// SVG 图表几何小工具：比例尺、路径、温度/时间域。
import type { CompiledPlan, CompiledSegment } from '../types'
import { niceTempTicks, niceTimeTicks } from './clock'

export interface Box {
  w: number
  h: number
  m: { l: number; r: number; t: number; b: number }
}

export interface Scales {
  x: (v: number) => number
  y: (v: number) => number
  xMin: number
  xMax: number
  yMin: number
  yMax: number
  plotW: number
  plotH: number
}

export function makeScales(xMin: number, xMax: number, yMin: number, yMax: number, box: Box): Scales {
  const plotW = box.w - box.m.l - box.m.r
  const plotH = box.h - box.m.t - box.m.b
  const xSpan = xMax - xMin || 1
  const ySpan = yMax - yMin || 1
  return {
    x: (v) => box.m.l + ((v - xMin) / xSpan) * plotW,
    y: (v) => box.m.t + ((yMax - v) / ySpan) * plotH,
    xMin,
    xMax,
    yMin,
    yMax,
    plotW,
    plotH,
  }
}

/** 单段曲线路径（保温为水平线；升降为线性）。边界跳变由调用方另画。 */
export function segmentPath(cs: CompiledSegment, sx: (v: number) => number, sy: (v: number) => number): string {
  if (cs.seg.kind === 'hold') {
    const y = sy(cs.seg.targetTemp)
    return `M ${sx(cs.t0).toFixed(2)} ${y.toFixed(2)} L ${sx(cs.t1).toFixed(2)} ${y.toFixed(2)}`
  }
  return `M ${sx(cs.t0).toFixed(2)} ${sy(cs.tempIn).toFixed(2)} L ${sx(cs.t1).toFixed(2)} ${sy(cs.tempOut).toFixed(2)}`
}

/** 一份编译计划的温度值域（含等待温度与所有端点）。 */
export function tempDomain(cp: CompiledPlan, pad = 40): [number, number] {
  const vals: number[] = [cp.plan.startTemp]
  for (const cs of cp.segments) {
    vals.push(cs.tempIn, cs.tempOut, cs.seg.targetTemp)
  }
  const ticks = niceTempTicks(Math.min(...vals) - pad, Math.max(...vals) + pad, 7)
  return [ticks[0], ticks[ticks.length - 1]]
}

export function timeDomain(cp: CompiledPlan): [number, number] {
  const ticks = niceTimeTicks(0, Math.max(cp.totalMin, 1), 8)
  return [0, ticks[ticks.length - 1]]
}

/** 把鼠标事件坐标换算为 SVG viewBox 坐标。 */
export function eventToSvg(e: MouseEvent, svg: SVGSVGElement, vbW: number, vbH: number): { x: number; y: number } {
  const rect = svg.getBoundingClientRect()
  return {
    x: ((e.clientX - rect.left) / rect.width) * vbW,
    y: ((e.clientY - rect.top) / rect.height) * vbH,
  }
}
