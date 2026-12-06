import {
  DEFAULT_DEVICE,
  type DeviceModel,
  simulateReading,
} from './device'
import type { Sample } from './fit'
import { type Point, mulberry32 } from './geometry'
import { findLayout, type LayoutDefinition } from './layout'

/** Deterministic gaussian noise (Box-Muller), so a demo session replays identically. */
export function gaussianNoise(sigma: number, rng: () => number): Point {
  if (sigma <= 0) return { x: 0, y: 0 }
  const u1 = Math.max(1e-9, rng())
  const u2 = rng()
  const r = Math.sqrt(-2 * Math.log(u1)) * sigma
  return { x: r * Math.cos(2 * Math.PI * u2), y: r * Math.sin(2 * Math.PI * u2) }
}

export { simulateReading }

export function cloneDevice(dev: DeviceModel): DeviceModel {
  return { ...dev }
}

export function sameDevice(a: DeviceModel, b: DeviceModel): boolean {
  return (
    Math.abs(a.offsetX - b.offsetX) < 1e-9 &&
    Math.abs(a.offsetY - b.offsetY) < 1e-9 &&
    Math.abs(a.scale - b.scale) < 1e-9 &&
    Math.abs(a.shear - b.shear) < 1e-9 &&
    Math.abs(a.rotationDeg - b.rotationDeg) < 1e-9
  )
}

/** Produce a raw reading for a target, with optional sensor noise. */
export function measureTarget(
  target: Point,
  device: DeviceModel,
  sigma: number,
  seedBase = 1234,
): Point {
  const rng = mulberry32(seedBase)
  const noise = gaussianNoise(sigma, rng)
  const base = simulateReading(device, target)
  return { x: base.x + noise.x, y: base.y + noise.y }
}

export interface CreateSamplesOptions {
  device: DeviceModel
  sigma: number
  layout: LayoutDefinition
}

/** Capture every calibration point once (used by demos and "capture all"). */
export function createSamples({ device, sigma, layout }: CreateSamplesOptions): Sample[] {
  return layout.calPoints.map((pt, i) => {
    const raw = measureTarget(pt.target, device, sigma, 100 + i * 780)
    return {
      id: pt.id,
      target: { ...pt.target },
      raw,
      history: [{ ...raw }],
      excluded: false,
      kind: 'normal' as const,
      redoCount: 0,
      deviceAtCapture: cloneDevice(device),
      captured: true,
    }
  })
}

/** Re-capture one sample, keeping every previous reading in `history`. */
export function recaptureSample(
  sample: Sample,
  device: DeviceModel,
  sigma: number,
  seedBase = 5000,
  index = 0,
): Sample {
  const raw = measureTarget(sample.target, device, sigma, seedBase + index)
  return {
    ...sample,
    raw,
    history: [...sample.history.map((h) => ({ ...h })), { ...raw }],
    redoCount: sample.redoCount + 1,
    captured: true,
  }
}

/**
 * Push a reading off target on purpose (the "bad sample" teaching case). The
 * offset is remembered so later re-captures keep the deliberate error.
 */
export function injectError(sample: Sample, dx: number, dy: number): Sample {
  const injected = { x: (sample.injected?.x ?? 0) + dx, y: (sample.injected?.y ?? 0) + dy }
  const raw = { x: sample.raw.x + dx, y: sample.raw.y + dy }
  return {
    ...sample,
    raw,
    history: [...sample.history.map((h) => ({ ...h })), { ...raw }],
    kind: 'bit',
    injected,
    captured: true,
  }
}

export { DEFAULT_DEVICE, findLayout }
