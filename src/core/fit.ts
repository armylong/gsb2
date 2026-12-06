import {
  DIAGRAM,
  type AffineMatrix,
  type Point,
  type ResidualSummary,
  applyMatrix,
  distance,
  invert,
  residualSummary,
  spreadMetrics,
} from './geometry'
import type { DeviceModel } from './device'

/** A calibration sample: what the device reported vs where the target actually is. */
export interface Sample {
  id: string
  /** Target point in diagram coordinates. */
  target: Point
  /** Most recent raw reading reported by the device, diagram coordinates. */
  raw: Point
  /** Every previous reading, oldest first. Redoing a point keeps the record. */
  history: Point[]
  /** Excluded samples are kept in the record but not used for fitting. */
  excluded: boolean
  /** 'bit' marks sampled pairs that were deliberately pushed off target. */
  kind: 'normal' | 'bit'
  /** Number of times this sample has been redone. */
  redoCount: number
  /** Device model active when this reading was captured (for the record). */
  deviceAtCapture: DeviceModel
  /** Deliberate error added on top of the simulated reading (teaching case). */
  injected?: Point
  /** False until the student has actually touched this target in the current run. */
  captured?: boolean
}

/** Reason a fit cannot be trusted. */
export type FitProblemCode = 'too-few' | 'collinear' | 'narrow-cloud'

export interface FitProblem {
  code: FitProblemCode
  message: string
}

export interface FitDiagnostics {
  /** Samples handed to the solver. */
  usedCount: number
  /** Singularity / condition measure. Cap of 15 with 6 samples. */
  condition: number
  /** RMS radius of the used raw sample cloud relative to the diagram diagonal. */
  coverage: number
  /** Aspect ratio of the used raw sample cloud. */
  aspect: number
  /** True when the system is (near) singular and the matrix is flagged unreliable. */
  illConditioned: boolean
  problems: FitProblem[]
}

export interface FitResult {
  /** Raw -> target matrix; also maps every reading to the calibrated position. */
  matrix: AffineMatrix
  /** Residual distance for each used sample, keyed by id. */
  residuals: Map<string, number>
  /** Calibration error summary over used samples. */
  summary: ResidualSummary
  diagnostics: FitDiagnostics
  /** Matrix is mathematically valid (det non-zero) and enough samples existed. */
  ok: boolean
}

export const MIN_SAMPLES = 3
export const CONDITION_LIMIT = 15
/** Aspect ratio above which the sample cloud is treated as (near) collinear. */
export const COLLINEAR_RATIO = 200

/**
 * Least-squares affine fit mapping raw -> target.
 * Solves two independent 3-unknown systems, using the symmetric 3x3 normal equations.
 * Returns a degenerate result (ok: false) with diagnostics when fewer than three
 * samples exist, so the UI can explain the problem instead of showing nothing.
 */
export function fitAffine(samples: readonly Sample[]): FitResult | null {
  const used = samples.filter((s) => !s.excluded && s.captured !== false)
  if (used.length < MIN_SAMPLES) return degenerateResult(used)

  const n = used.length
  let sx = 0
  let sy = 0
  let stx = 0
  let sty = 0
  let sxx = 0
  let sxy = 0
  let syy = 0
  let sxtx = 0
  let sxty = 0
  let sytx = 0
  let syty = 0
  for (const s of used) {
    const { x, y } = s.raw
    const { x: tx, y: ty } = s.target
    sx += x
    sy += y
    stx += tx
    sty += ty
    sxx += x * x
    sxy += x * y
    syy += y * y
    sxtx += x * tx
    sxty += x * ty
    sytx += y * tx
    syty += y * ty
  }

  // Normal equations:
  // [sxx sxy sx] [a]   [sxtx]
  // [sxy syy sy] [b] = [sytx]
  // [sx  sy  n ] [c]   [stx ]
  // and the same with target y for [d e f].
  const A = [
    [sxx, sxy, sx],
    [sxy, syy, sy],
    [sx, sy, n],
  ]
  const solve3 = (rhs: [number, number, number]): [number, number, number] | null => {
    const M = A.map((row, i) => [...row, rhs[i]])
    // Gaussian elimination with partial pivoting
    for (let col = 0; col < 3; col++) {
      let pivot = col
      for (let r = col + 1; r < 3; r++) {
        if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r
      }
      if (Math.abs(M[pivot][col]) < 1e-9) return null
      if (pivot !== col) {
        const tmp = M[pivot]
        M[pivot] = M[col]
        M[col] = tmp
      }
      const pv = M[col][col]
      for (let r = 0; r < 3; r++) {
        if (r === col) continue
        const factor = M[r][col] / pv
        for (let k = col; k < 4; k++) M[r][k] -= factor * M[col][k]
      }
    }
    return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]]
  }

  const rowX = solve3([sxtx, sytx, stx])
  const rowY = solve3([sxty, syty, sty])
  if (!rowX || !rowY) {
    // Degenerate geometry. Still build a result object so the UI can explain why.
    return degenerateResult(used)
  }

  const matrix: AffineMatrix = [rowX[0], rowX[1], rowX[2], rowY[0], rowY[1], rowY[2]]
  const residuals = new Map<string, number>()
  for (const s of used) {
    residuals.set(s.id, distance(applyMatrix(matrix, s.raw), s.target))
  }
  const diagnostics = diagnose(used, matrix)
  return {
    matrix,
    residuals,
    summary: residualSummary([...residuals.values()]),
    diagnostics,
    ok: diagnostics.problems.length === 0 || !diagnostics.illConditioned,
  }
}

function degenerateResult(used: readonly Sample[]): FitResult {
  const mat: AffineMatrix = [1, 0, 0, 0, 1, 0]
  const residuals = new Map<string, number>()
  for (const s of used) residuals.set(s.id, distance(applyMatrix(mat, s.raw), s.target))
  const diagnostics = diagnose(used, mat)
  return {
    matrix: mat,
    residuals,
    summary: residualSummary([...residuals.values()]),
    diagnostics,
    ok: false,
  }
}

/**
 * Diagnose sample layout. The condition number is estimated from the raw sample
 * covariance (major/minor axis ratio of the cloud), which is exactly what the
 * affine solve's normal equations see (up to an eigenvalue square root).
 */
export function diagnose(used: readonly Sample[], _matrix?: AffineMatrix): FitDiagnostics {
  const raw = used.map((s) => s.raw)
  const metrics = spreadMetrics(raw)
  const problems: FitProblem[] = []
  let condition = metrics.ratio
  if (used.length < MIN_SAMPLES) {
    problems.push({ code: 'too-few', message: `参与标定的点数只有 ${used.length} 个，少于 ${MIN_SAMPLES} 个无法求仿射变换。` })
  }
  if (used.length >= 3 && metrics.ratio > CONDITION_LIMIT && metrics.ratio <= COLLINEAR_RATIO) {
    problems.push({ code: 'narrow-cloud', message: `采样点挤在一条窄带里（宽度/长度比约 1:${metrics.ratio.toFixed(1)}），垂直方向的信息不足，误差被放大。` })
  }
  if (used.length >= 3 && metrics.coverage < 0.08) {
    problems.push({ code: 'narrow-cloud', message: `采样点只覆盖了屏幕很小一块（约 ${(metrics.coverage * 100).toFixed(1)}% 范围），中心以外的外推不可靠。` })
  }
  if (!Number.isFinite(metrics.ratio) || metrics.ratio > COLLINEAR_RATIO) {
    if (used.length >= MIN_SAMPLES) {
      problems.push({ code: 'collinear', message: '采样点几乎排成一条直线，无法确定垂直于该方向的尺度，矩阵不可靠。' })
    }
    condition = Infinity
  }
  const illConditioned = !Number.isFinite(condition) || condition > CONDITION_LIMIT || metrics.coverage < 0.08
  return {
    usedCount: used.length,
    condition: Number.isFinite(condition) ? condition : Infinity,
    coverage: metrics.coverage,
    aspect: condition,
    illConditioned,
    problems,
  }
}

/** Inverse mapping (calibrated position -> raw reading) for drawing guides. */
export function inverseOf(matrix: AffineMatrix): AffineMatrix | null {
  return invert(matrix)
}

/** Residual error for a single sample under the current fit. */
export function sampleResidual(fit: FitResult | null, sample: Sample): number | null {
  if (!fit || fit.diagnostics.illConditioned) return null
  const v = fit.residuals.get(sample.id)
  return v === undefined ? null : v
}

/** Centroid of a target layout (for drawing capture handles). */
export function centroid(points: readonly Point[]): Point {
  if (points.length === 0) return { x: DIAGRAM.center.x, y: DIAGRAM.center.y }
  return {
    x: points.reduce((s, p) => s + p.x, 0) / points.length,
    y: points.reduce((s, p) => s + p.y, 0) / points.length,
  }
}
