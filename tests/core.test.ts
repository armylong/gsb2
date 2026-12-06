import { describe, expect, it } from 'vitest'
import {
  DIAGRAM,
  add,
  applyMatrix,
  distance,
  invert,
  multiply,
  rotationAbout,
  scaleAbout,
  shearAbout,
  spreadMetrics,
  translation,
} from '../src/core/geometry'
import { DEFAULT_DEVICE, deviceMatrix, simulateReading } from '../src/core/device'
import { type Sample, diagnose, fitAffine } from '../src/core/fit'
import { createSamples, measureTarget, recaptureSample } from '../src/core/session'
import { findLayout } from '../src/core/layout'
import { DEMO_PRESETS, loadPreset } from '../src/core/demo'

function sample(id: string, raw: [number, number], target: [number, number]): Sample {
  return {
    id,
    raw: { x: raw[0], y: raw[1] },
    target: { x: target[0], y: target[1] },
    history: [{ x: raw[0], y: raw[1] }],
    excluded: false,
    kind: 'normal',
    redoCount: 0,
    deviceAtCapture: DEFAULT_DEVICE,
  }
}

describe('geometry', () => {
  it('applies and inverts matrices', () => {
    const m = multiply(translation(30, -10), rotationAbout({ x: 0, y: 0 }, 30))
    const inv = invert(m)!
    const p = { x: 123, y: 456 }
    expect(applyMatrix(inv, applyMatrix(m, p))).toEqual(p)
  })

  it('shears x as a function of y about the centre', () => {
    const k = shearAbout(DIAGRAM.center, 0.1)
    expect(applyMatrix(k, DIAGRAM.center)).toEqual(DIAGRAM.center)
    expect(applyMatrix(k, { x: 500, y: 400 }).x).toBe(510)
  })

  it('does not change a vector length under rotation', () => {
    const r = rotationAbout({ x: 0, y: 0 }, 45)
    const a = { x: 10, y: 0 }
    const b = applyMatrix(r, a)
    expect(distance({ x: 0, y: 0 }, b)).toBeCloseTo(10)
  })

  it('measures collinearity from the cloud aspect ratio', () => {
    const line = spreadMetrics([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 200, y: 0 },
    ])
    expect(line.ratio).toBe(Infinity)
    const blob = spreadMetrics([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
      { x: 100, y: 100 },
    ])
    expect(blob.ratio).toBeCloseTo(1, 5)
  })

  it('scaleAbout keeps the centre fixed', () => {
    const s = scaleAbout({ x: 500, y: 300 }, 2)
    expect(applyMatrix(s, DIAGRAM.center)).toEqual(DIAGRAM.center)
    expect(applyMatrix(s, { x: 600, y: 300 }).x).toBe(700)
  })

  it('adds points componentwise', () => {
    expect(add({ x: 1, y: 2 }, { x: 3, y: 4 })).toEqual({ x: 4, y: 6 })
  })
})

describe('device model', () => {
  it('reports exactly the target when there is no distortion', () => {
    const p = { x: 321, y: 123 }
    expect(simulateReading(DEFAULT_DEVICE, p)).toEqual(p)
  })

  it('composes offset, scale, shear and rotation in the documented order', () => {
    const dev = { offsetX: 20, offsetY: 10, scale: 1, shear: 0.2, rotationDeg: 0 }
    const p = { x: 500, y: 400 }
    const raw = simulateReading(dev, p)
    expect(raw.x).toBeCloseTo(540, 8) // 20 from shear + 20 offset
    expect(raw.y).toBeCloseTo(410, 8)
  })
})

describe('affine fit', () => {
  it('recovers an exact affine map from three or more samples', () => {
    const dev = { offsetX: 25, offsetY: -15, scale: 0.95, shear: 0.05, rotationDeg: 3 }
    const layout = findLayout('grid9')
    const samples = layout.calPoints.map((pt, i) => {
      const raw = simulateReading(dev, pt.target)
      return sample(`s${i}`, [raw.x, raw.y], [pt.target.x, pt.target.y])
    })
    const fit = fitAffine(samples)!
    expect(fit.ok).toBe(true)
    expect(fit.summary.max).toBeCloseTo(0, 6)
    // calibrated reading lands on its target
    const m = fit.matrix
    expect(distance(applyMatrix(m, samples[4].raw), samples[4].target)).toBeCloseTo(0, 6)
  })

  it('ignores excluded samples completely', () => {
    const dev = { offsetX: 0, offsetY: 0, scale: 1, shear: 0.05, rotationDeg: 0 }
    const layout = findLayout('grid9')
    const samples = layout.calPoints.map((pt, i) => {
      const raw = simulateReading(dev, pt.target)
      return sample(`s${i}`, [raw.x, raw.y], [pt.target.x, pt.target.y])
    })
    samples[3] = { ...samples[3], excluded: true, raw: { x: 9000, y: 9000 } }
    const fit = fitAffine(samples)!
    expect(distance(applyMatrix(fit.matrix, samples[4].raw), samples[4].target)).toBeCloseTo(0, 6)
  })

  it('flags too few samples', () => {
    const few = [sample('a', [0, 0], [0, 0]), sample('b', [1, 0], [1, 0])]
    const fit = fitAffine(few)!
    expect(fit.ok).toBe(false)
    expect(fit.diagnostics.problems.some((p) => p.code === 'too-few')).toBe(true)
  })

  it('flags a collinear sample set', () => {
    const line = [0, 1, 2].map((i) => sample(`${i}`, [i * 100, 0], [i * 100, 0]))
    const fit = fitAffine(line)!
    expect(fit.ok).toBe(false)
    expect(fit.diagnostics.problems.some((p) => p.code === 'collinear')).toBe(true)
    expect(fit.diagnostics.problems.some((p) => p.code === 'narrow-cloud')).toBe(true)
  })

  it('flags a narrow cloud that is not perfectly collinear', () => {
    const narrow = [
      sample('a', [0, 0], [0, 0]),
      sample('b', [500, 12], [500, 0]),
      sample('c', [1000, 0], [1000, 0]),
    ]
    const fit = fitAffine(narrow)!
    expect(fit.diagnostics.problems.some((p) => p.code === 'narrow-cloud')).toBe(true)
  })

  it('reports condition growth as the sample layout degenerates', () => {
    const wide = diagnose([
      sample('a', [80, 80], [80, 80]),
      sample('b', [920, 80], [920, 80]),
      sample('c', [80, 520], [80, 520]),
      sample('d', [920, 520], [920, 520]),
    ])
    const narrow = diagnose([
      sample('a', [80, 80], [80, 80]),
      sample('b', [920, 90], [920, 80]),
      sample('c', [80, 520], [80, 520]),
      sample('d', [920, 530], [920, 520]),
    ])
    expect(wide.condition).toBeLessThan(3)
    expect(narrow.condition).toBeGreaterThan(wide.condition)
  })

  it('the residuals are smallest for a well-conditioned layout', () => {
    const dev = { offsetX: 20, offsetY: 10, scale: 0.97, shear: 0.03, rotationDeg: 1 }
    const layout = findLayout('grid9')
    const samples = layout.calPoints.map((pt, i) => {
      const raw = simulateReading(dev, pt.target)
      return sample(`s${i}`, [raw.x, raw.y], [pt.target.x, pt.target.y])
    })
    const fit = fitAffine(samples)!
    expect(fit.summary.rms).toBeLessThan(0.001)
  })
})

describe('session helpers', () => {
  it('recapture keeps the previous reading in history', () => {
    const s = sample('a', [100, 100], [100, 100])
    const next = recaptureSample(s, DEFAULT_DEVICE, 0)
    expect(next.history.length).toBe(2)
    expect(next.redoCount).toBe(1)
    expect(next.raw).toEqual({ x: 100, y: 100 })
  })

  it('measurement is deterministic with the same seed', () => {
    const a = measureTarget({ x: 100, y: 100 }, DEFAULT_DEVICE, 2, 42)
    expect(a.x).toBe(measureTarget({ x: 100, y: 100 }, DEFAULT_DEVICE, 2, 42).x)
  })

  it('createSamples returns one sample per layout point', () => {
    const layout = findLayout('grid9')
    const samples = createSamples({ device: DEFAULT_DEVICE, sigma: 0, layout })
    expect(samples).toHaveLength(layout.calPoints.length)
    expect(samples[0].history).toHaveLength(1)
  })
})

describe('demo presets', () => {
  it('contains ideal, skew and bad presets', () => {
    expect(DEMO_PRESETS.map((p) => p.id)).toEqual(['ideal', 'skew', 'bad'])
  })

  it('the bad preset has two deliberately wrong samples', () => {
    const bad = DEMO_PRESETS.find((p) => p.id === 'bad')!
    expect(bad.badSamples).toHaveLength(2)
    expect(loadPreset('bad').samples.filter((s) => s.kind === 'bit')).toHaveLength(2)
  })
})
