// 求值引擎：把"操作序列 + 参照系选择"展开为逐步的纸面坐标与随图坐标系。
//
// 关键约定（对应要求2）：
//   纸面原轴(paper)：本步直接对纸面坐标施加 T，随图坐标系 L 不动；
//   随图轴(moving)：本步对随图坐标施加 T，即纸面上的有效变换 L·T·L⁻¹，
//                   随图坐标系更新为 L·T。
// 所有等距变换求逆只取 det=±1 的逆阵，精确分支下严格无舍入。

import {
  Affine, Point, applyAffine, compose, identityAffine, isometryInverse,
  reflectionLineAngle, reflectionThroughPoints, rotationAffine, translationAffine,
} from '../math/geometry'
import { exactFromFraction, isExact, numFromFraction } from '../math/exact'
import { parseFractionInput } from '../math/fraction'
import type {
  EvalResult, Id, Operation, ReflectOp, RotateOp, StepState, TransformDoc, TranslateOp,
} from './types'

const newId = (): Id => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}
export { newId }

const parsePoint = (xs: string, ys: string): [Point, string | null] => {
  const x = parseFractionInput(xs)
  const y = parseFractionInput(ys)
  if (!x) return [{ x: numFromFraction(parseFractionInput('0')!), y: numFromFraction(parseFractionInput('0')!) }, 'x 坐标无法解析']
  if (!y) return [{ x: numFromFraction(x), y: numFromFraction(parseFractionInput('0')!) }, 'y 坐标无法解析']
  return [{ x: numFromFraction(x), y: numFromFraction(y) }, null]
}

const parseAngle = (s: string): number => {
  const f = parseFractionInput(s)
  if (!f) return Number.NaN
  return Number(f.n) / Number(f.d)
}

const buildTransform = (op: Operation): [Affine, string | null] => {
  if (op.kind === 'translate') return buildTranslate(op)
  if (op.kind === 'rotate') return buildRotate(op)
  return buildReflect(op)
}

const buildTranslate = (op: TranslateOp): [Affine, string | null] => {
  const dx = parseFractionInput(op.dx)
  const dy = parseFractionInput(op.dy)
  if (!dx) return [identityAffine, '平移量 dx 无法解析']
  if (!dy) return [identityAffine, '平移量 dy 无法解析']
  return [translationAffine(exactFromFraction(dx), exactFromFraction(dy)), null]
}

const buildRotate = (op: RotateOp): [Affine, string | null] => {
  const [center, err] = parsePoint(op.cx, op.cy)
  if (err) return [identityAffine, err]
  const angle = parseAngle(op.angle)
  if (Number.isNaN(angle)) return [identityAffine, '旋转角度无法解析']
  return [rotationAffine(center, angle), null]
}

const buildReflect = (op: ReflectOp): [Affine, string | null] => {
  const [A, err] = parsePoint(op.ax, op.ay)
  if (err) return [identityAffine, err]
  if (op.lineMode === 'angle') {
    const angle = parseAngle(op.angle)
    if (Number.isNaN(angle)) return [identityAffine, '直线角度无法解析']
    return [reflectionLineAngle(A, angle), null]
  }
  const [B, errB] = parsePoint(op.bx, op.by)
  if (errB) return [identityAffine, errB]
  if (B.x === A.x && B.y === A.y) return [identityAffine, '翻转直线的两个点重合了']
  return [reflectionThroughPoints(A, B), null]
}

const containsFloat = (p: Point): boolean => !isExact(p.x) || !isExact(p.y)

export const evaluate = (doc: TransformDoc): EvalResult => {
  const errors: Record<Id, string> = {}
  const steps: StepState[] = []

  const paper0: Record<Id, Point> = {}
  const local0: Record<Id, Point> = {}
  for (const v of doc.vertices) {
    paper0[v.id] = v.pos
    local0[v.id] = v.pos
  }
  let frame: Affine = identityAffine
  let approximate = false

  steps.push({
    activeOpIds: [],
    paper: paper0,
    local: local0,
    frame,
    effective: identityAffine,
    approximate: false,
  })

  const activeOpIds: Id[] = []

  for (const op of doc.operations) {
    if (!op.enabled) {
      // 关掉的操作：状态完全不变，只在步骤条上留一个灰色标记
      const prev = steps[steps.length - 1]
      steps.push({ ...prev, activeOpIds: [...activeOpIds], effective: identityAffine })
      continue
    }

    const [T, err] = buildTransform(op)
    if (err) {
      errors[op.id] = err
      const prev = steps[steps.length - 1]
      steps.push({ ...prev, activeOpIds: [...activeOpIds], effective: identityAffine })
      continue
    }
    activeOpIds.push(op.id)

    const frameInv = isometryInverse(frame)
    // 纸面原轴：T 直接作用纸面，随图系跟着同样运动，L' = T·L；
    // 随图轴：T 作用在随图坐标上，纸面上等效为 L·T·L⁻¹，L' = L·T。
    const effective: Affine = op.frame === 'moving'
      ? compose(compose(frame, T), frameInv)
      : T
    const newFrame: Affine = op.frame === 'moving' ? compose(frame, T) : compose(T, frame)
    const newFrameInv = isometryInverse(newFrame)

    const paper: Record<Id, Point> = {}
    const local: Record<Id, Point> = {}
    let stepApprox: boolean = approximate
    for (const v of doc.vertices) {
      const prevPaper = steps[steps.length - 1].paper[v.id]
      const nextPaper = applyAffine(effective, prevPaper)
      paper[v.id] = nextPaper
      local[v.id] = applyAffine(newFrameInv, nextPaper)
      if (containsFloat(nextPaper)) stepApprox = true
    }

    approximate = stepApprox
    frame = newFrame
    steps.push({
      activeOpIds: [...activeOpIds],
      paper,
      local,
      frame,
      effective,
      approximate,
    })
  }

  return { steps, errors }
}

/** 重排时保持 id 稳定（要求3：追踪只认 id，重排不会连错点）。 */
export const reorderOperations = (doc: TransformDoc, from: number, to: number): TransformDoc => {
  const ops = [...doc.operations]
  const [moved] = ops.splice(from, 1)
  ops.splice(to, 0, moved)
  return { ...doc, operations: ops }
}
