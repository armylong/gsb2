/** Core geometry for the touch-screen calibration demo. No DOM / framework dependencies. */

export interface Point {
  x: number
  y: number
}

/** Affine matrix [a b c d e f] mapping (x, y) -> (a*x + b*y + c, d*x + e*y + f). */
export type AffineMatrix = readonly [number, number, number, number, number, number]

export const IDENTITY: AffineMatrix = [1, 0, 0, 0, 1, 0]

/** Logical diagram space. Display size never changes these coordinates. */
export const DIAGRAM = {
  width: 1000,
  height: 600,
  center: { x: 500, y: 300 } as Point,
  /** viewBox adds a small margin so distorted readings near the edge stay visible. */
  margin: 24,
  viewWidth: 1048,
  viewHeight: 648,
  diagonal: Math.hypot(1000, 600),
} as const

export function point(x: number, y: number): Point {
  return { x, y }
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function add(a: Point, b: Point): Point {
  return { x: a.x + b.x, y: a.y + b.y }
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

/** Apply an affine matrix to a point. */
export function applyMatrix(m: AffineMatrix, p: Point): Point {
  return {
    x: m[0] * p.x + m[1] * p.y + m[2],
    y: m[3] * p.x + m[4] * p.y + m[5],
  }
}

/** Compose two affine matrices: result = second ∘ first (apply first, then second). */
export function multiply(second: AffineMatrix, first: AffineMatrix): AffineMatrix {
  return [
    second[0] * first[0] + second[1] * first[3],
    second[0] * first[1] + second[1] * first[4],
    second[0] * first[2] + second[1] * first[5] + second[2],
    second[3] * first[0] + second[4] * first[3],
    second[3] * first[1] + second[4] * first[4],
    second[3] * first[2] + second[4] * first[5] + second[5],
  ]
}

export function invert(m: AffineMatrix): AffineMatrix | null {
  const det = m[0] * m[4] - m[1] * m[3]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  return [
    m[4] / det,
    -m[1] / det,
    (m[1] * m[5] - m[4] * m[2]) / det,
    -m[3] / det,
    m[0] / det,
    (m[3] * m[2] - m[0] * m[5]) / det,
  ]
}

export function translation(tx: number, ty: number): AffineMatrix {
  return [1, 0, tx, 0, 1, ty]
}

export function scaleAbout(center: Point, sx: number, sy = sx): AffineMatrix {
  return multiply(
    translation(center.x, center.y),
    multiply([sx, 0, 0, 0, sy, 0], translation(-center.x, -center.y)),
  )
}

/** Shear in x as a function of y: (x, y) -> (x + k*y, y). */
export function shearAbout(center: Point, k: number): AffineMatrix {
  return multiply(
    translation(center.x, center.y),
    multiply([1, k, 0, 0, 1, 0], translation(-center.x, -center.y)),
  )
}

export function rotationAbout(center: Point, degrees: number): AffineMatrix {
  const rad = (degrees * Math.PI) / 180
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  return multiply(
    translation(center.x, center.y),
    multiply([c, -s, 0, s, c, 0], translation(-center.x, -center.y)),
  )
}

/** Normalised covariance of a point set, used to diagnose weak sample layouts. */
export interface SpreadMetrics {
  /** sqrt(λmax / λmax?) – ratio of major to minor axis; Infinity when points are collinear. */
  ratio: number
  /** sqrt(λmax): RMS radius of the sample cloud, in logical units. */
  spread: number
  /** Fraction of the diagram diagonal covered by the RMS radius. */
  coverage: number
  count: number
}

export function spreadMetrics(points: readonly Point[], diagonal = DIAGRAM.diagonal): SpreadMetrics {
  const n = points.length
  if (n < 2) {
    return { ratio: Infinity, spread: 0, coverage: 0, count: n }
  }
  const mx = points.reduce((s, p) => s + p.x, 0) / n
  const my = points.reduce((s, p) => s + p.y, 0) / n
  let uu = 0
  let uv = 0
  let vv = 0
  for (const p of points) {
    const u = p.x - mx
    const v = p.y - my
    uu += u * u
    uv += u * v
    vv += v * v
  }
  uu /= n
  uv /= n
  vv /= n
  const trace = uu + vv
  const disc = Math.sqrt(Math.max(0, (uu - vv) ** 2 + 4 * uv * uv))
  const major = Math.max(0, (trace + disc) / 2)
  const minor = Math.max(0, (trace - disc) / 2)
  const spread = Math.sqrt(major)
  const ratio = minor <= 1e-9 ? Infinity : Math.sqrt(major / minor)
  return { ratio, spread, coverage: spread / diagonal, count: n }
}

/** Response of a vector (the raw→target estimate) under affine solving is measured separately in fit.ts. */
export interface ResidualSummary {
  count: number
  rms: number
  max: number
}

export function residualSummary(values: readonly number[]): ResidualSummary {
  if (values.length === 0) return { count: 0, rms: 0, max: 0 }
  let sumSq = 0
  let max = 0
  for (const v of values) {
    sumSq += v * v
    if (v > max) max = v
  }
  return { count: values.length, rms: Math.sqrt(sumSq / values.length), max }
}

/** Deterministic PRNG for reproducible synthetic readings. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
