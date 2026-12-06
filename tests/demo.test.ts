import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DEVICE,
  deviceMatrix,
  simulateReading,
} from '../src/core/device'
import { clientToLogical, pxPerLogical } from '../src/display/stage'
import { VIEW } from '../src/display/stage'
import { add, applyMatrix, distance, invert, rotationAbout, scaleAbout, shearAbout, multiply, translation } from '../src/core/geometry'
import { fitAffine, type Sample } from '../src/core/fit'
import { findLayout } from '../src/core/layout'
import { validateCalibration, serializeCalibration, type SavedCalibration } from '../src/core/persistence'
import { DEMO_PRESETS, loadPreset } from '../src/core/demo'
import { createSamples, measureTarget, recaptureSample, simulateReading as sessionSimulate } from '../src/core/session'

function sample(id: string, raw: [number, number], target: [number, number], extra: Partial<Sample> = {}): Sample {
  return {
    id,
    raw: { x: raw[0], y: raw[1] },
    target: { x: target[0], y: target[1] },
    history: [{ x: raw[0], y: raw[1] }],
    excluded: false,
    kind: 'normal',
    redoCount: 0,
    deviceAtCapture: DEFAULT_DEVICE,
    captured: true,
    ...extra,
  }
}

describe('display mapping is independent of rendered size', () => {
  it('maps the same fraction of a box to the same logical point at any size', () => {
    const small = { left: 0, top: 0, width: 540, height: 340 }
    const large = { left: 120, top: 40, width: 1080, height: 680 }
    const fraction = { fx: 0.25, fy: 0.5 }
    const a = clientToLogical(small, small.left + small.width * fraction.fx, small.top + small.height * fraction.fy)
    const b = clientToLogical(large, large.left + large.width * fraction.fx, large.top + large.height * fraction.fy)
    expect(a.x).toBeCloseTo(b.x, 8)
    expect(a.y).toBeCloseTo(b.y, 8)
  })

  it('accounts for letterboxing when the element aspect differs from the viewBox', () => {
    // element is wider than 1080/680 -> the fitted diagram is centred horizontally
    const rect = { left: 0, top: 0, width: 2000, height: 680 }
    const centre = clientToLogical(rect, 1000, 340)
    expect(centre.x).toBeCloseTo(VIEW.x + VIEW.width / 2, 5)
    expect(centre.y).toBeCloseTo(VIEW.y + VIEW.height / 2, 5)
  })

  it('reports a smaller pixels-per-logical factor for a smaller box', () => {
    expect(pxPerLogical({ left: 0, top: 0, width: 540, height: 340 })).toBeLessThan(
      pxPerLogical({ left: 0, top: 0, width: 1080, height: 680 }),
    )
  })
})

describe('geometry helpers used by the fit', () => {
  it('multiply applies the first matrix, then the second', () => {
    const t = translation(10, 0)
    const s = scaleAbout({ x: 0, y: 0 }, 2)
    const combined = multiply(s, t)
    const p = { x: 0, y: 0 }
    // translate first (10, 0), then scale -> (20, 0)
    expect(applyMatrix(combined, p)).toEqual({ x: 20, y: 0 })
  })

  it('invert returns null for singular matrices', () => {
    expect(invert([1, 2, 3, 2, 4, 6])).toBeNull()
  })

  it('add is componentwise', () => {
    expect(add({ x: 1, y: 2 }, { x: -3, y: 5 })).toEqual({ x: -2, y: 7 })
  })

  it('rotating and scaling compose about the same centre without drift', () => {
    const c = { x: 500, y: 300 }
    const m = multiply(rotationAbout(c, 17), scaleAbout(c, 0.93))
    const o = applyMatrix(m, c)
    expect(o.x).toBeCloseTo(c.x, 8)
    expect(o.y).toBeCloseTo(c.y, 8)
  })

  it('shear does not absorb into rotation (tilt needs both axes)', () => {
    const c = { x: 500, y: 300 }
    const sheared = shearAbout(c, 0.1)
    const a = applyMatrix(sheared, { x: 500, y: 100 })
    const b = applyMatrix(sheared, { x: 500, y: 500 })
    // x displacement flips sign with y; a pure rotation would not do this
    expect(a.x - 500).toBeCloseTo(-20, 8)
    expect(b.x - 500).toBeCloseTo(20, 8)
  })
})

describe('device model rotations', () => {
  it('rotating the device moves the reported point, and its distance from centre is preserved', () => {
    const dev = { ...DEFAULT_DEVICE, rotationDeg: 10 }
    const p = { x: 700, y: 300 }
    const raw = simulateReading(dev, p)
    expect(distance({ x: 500, y: 300 }, raw)).toBeCloseTo(200, 8)
    expect(raw.x).not.toBe(p.x)
  })

  it('offset and scale are independently visible', () => {
    const dev = { ...DEFAULT_DEVICE, offsetX: 20, offsetY: -10, scale: 1 }
    const p = { x: 600, y: 300 }
    expect(simulateReading(dev, p)).toEqual({ x: 620, y: 290 })
    const scaled = { ...DEFAULT_DEVICE, scale: 1.1 }
    expect(simulateReading(scaled, p)).toEqual({ x: 610, y: 300 })
  })

  it('deviceMatrix is an affine composition with no perspective term', () => {
    const m = deviceMatrix({ offsetX: 5, offsetY: 7, scale: 0.9, shear: 0.04, rotationDeg: 3 })
    expect(m).toHaveLength(6)
    expect(Number.isFinite(m[0]) && Number.isFinite(m[4])).toBe(true)
  })
})

describe('calibration fit under combined errors', () => {
  const dev = { offsetX: 38, offsetY: -26, scale: 0.94, shear: 0.06, rotationDeg: 2 }

  it('recovers a combined offset + scale + shear + rotation exactly', () => {
    const layout = findLayout('grid9')
    const samples = layout.calPoints.map((pt) =>
      sample(pt.id, [simulateReading(dev, pt.target).x, simulateReading(dev, pt.target).y], [pt.target.x, pt.target.y]),
    )
    const fit = fitAffine(samples)!
    expect(fit.ok).toBe(true)
    expect(fit.summary.max).toBeLessThan(1e-6)
  })

  it('a single bad sample pulls the whole matrix and is visible in residuals', () => {
    const layout = findLayout('grid9')
    const samples = layout.calPoints.map((pt) =>
      sample(pt.id, [simulateReading(dev, pt.target).x, simulateReading(dev, pt.target).y], [pt.target.x, pt.target.y]),
    )
    samples[3] = { ...samples[3], raw: { x: samples[3].raw.x - 70, y: samples[3].raw.y + 45 }, kind: 'bit' }
    const fit = fitAffine(samples)!
    const good = samples.filter((s) => s.id !== 'cal-B1')
    const goodResiduals = good.map((s) => fit.residuals.get(s.id)!)
    expect(Math.max(...goodResiduals)).toBeGreaterThan(5) // error spreads to other points
    expect(fit.residuals.get('cal-B1')!).toBeGreaterThan(20) // and the bad one is the worst
  })

  it('disabling the bad sample restores accuracy for everyone', () => {
    const layout = findLayout('grid9')
    const samples = layout.calPoints.map((pt) =>
      sample(pt.id, [simulateReading(dev, pt.target).x, simulateReading(dev, pt.target).y], [pt.target.x, pt.target.y]),
    )
    samples[3] = { ...samples[3], raw: { x: samples[3].raw.x - 70, y: samples[3].raw.y + 45 }, kind: 'bit', excluded: true }
    const fit = fitAffine(samples)!
    expect(fit.summary.rms).toBeLessThan(0.001)
  })
})

describe('session history', () => {
  it('redo keeps every earlier reading', () => {
    const s = createSamples({ device: DEFAULT_DEVICE, sigma: 0, layout: findLayout('grid9') })[0]
    const r1 = recaptureSample(s, DEFAULT_DEVICE, 0, 1, 0)
    const r2 = recaptureSample(r1, DEFAULT_DEVICE, 0, 2, 1)
    expect(r2.history.length).toBe(3)
    expect(r2.redoCount).toBe(2)
  })

  it('measureTarget is deterministic for the same seed', () => {
    expect(measureTarget({ x: 1, y: 2 }, DEFAULT_DEVICE, 3, 77)).toEqual(
      measureTarget({ x: 1, y: 2 }, DEFAULT_DEVICE, 3, 77),
    )
  })

  it('noise-free capture exactly equals the simulated reading', () => {
    const dev = { ...DEFAULT_DEVICE, offsetX: 12, scale: 0.95, shear: 0.05 }
    expect(measureTarget({ x: 300, y: 200 }, dev, 0, 5)).toEqual(sessionSimulate(dev, { x: 300, y: 200 }))
  })
})

describe('save / reopen round trip', () => {
  function makeState(): SavedCalibration {
    const layout = findLayout('grid9')
    const samples = createSamples({ device: DEMO_PRESETS[1].device, sigma: 1, layout })
    samples[3] = { ...samples[3], excluded: true, kind: 'bit' }
    return {
      version: 1,
      savedAt: '2026-01-01T00:00:00.000Z',
      name: '测试记录',
      device: DEMO_PRESETS[1].device,
      layoutId: 'grid9',
      samples,
      tests: layout.testPoints.map((t) => ({
        id: t.id,
        label: t.label,
        target: t.target,
        raw: { x: t.target.x + 30, y: t.target.y - 20 },
        history: [],
        deviceAtCapture: DEMO_PRESETS[1].device,
      })),
      probes: [],
      demoPresetId: 'skew',
      notes: '备注保留',
      paneAWidth: 42,
      paneBWidth: 58,
    }
  }

  it('preserves samples, exclusions and test points', () => {
    const state = makeState()
    const result = validateCalibration(JSON.parse(serializeCalibration(state)))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.samples).toHaveLength(state.samples.length)
    expect(result.value.samples[3].excluded).toBe(true)
    expect(result.value.samples[3].kind).toBe('bit')
    expect(result.value.tests).toHaveLength(state.tests.length)
    expect(result.value.tests[0].raw).toEqual(state.tests[0].raw)
    expect(result.value.notes).toBe('备注保留')
    expect(result.value.paneAWidth).toBe(42)
  })

  it('rejects malformed files with a readable message', () => {
    expect(validateCalibration(null).ok).toBe(false)
    expect(validateCalibration({ version: 2 }).ok).toBe(false)
    const broken = { ...makeState(), samples: [{}] }
    const result = validateCalibration(broken)
    expect(result.ok).toBe(false)
  })

  it('the saved preset samples reproduce the same fit after reopen', () => {
    const state = makeState()
    const reopened = validateCalibration(JSON.parse(serializeCalibration(state)))
    if (!reopened.ok) throw new Error('unexpected')
    const before = fitAffine(state.samples)!
    const after = fitAffine(reopened.value.samples)!
    expect(after.matrix[0]).toBeCloseTo(before.matrix[0], 12)
    expect(after.matrix[5]).toBeCloseTo(before.matrix[5], 12)
  })
})

describe('preset definitions', () => {
  it('the ideal preset has no shear', () => {
    expect(loadPreset('ideal').device.shear).toBe(0)
  })

  it('the skew preset has a real shear + rotation', () => {
    const state = loadPreset('skew')
    expect(Math.abs(state.device.shear)).toBeGreaterThan(0.02)
    expect(Math.abs(state.device.rotationDeg)).toBeGreaterThan(0)
  })

  it('the bad preset marks exactly the two injected samples', () => {
    const state = loadPreset('bad')
    expect(state.samples.filter((s) => s.kind === 'bit').map((s) => s.id)).toEqual(['cal-B1', 'cal-C3'])
  })
})
