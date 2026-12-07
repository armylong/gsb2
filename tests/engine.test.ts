import { describe, expect, it } from 'vitest'
import { evaluate } from '../src/state/engine'
import { defaultDoc } from '../src/state/factory'
import { sampleReflectThenRotate, sampleRotateThenReflect, sampleSymmetricSwap } from '../src/state/samples'
import { compareDocs, analyzeVertexPermutation } from '../src/state/compare'
import { numToNumber, exactFromInt } from '../src/math/exact'
import { applyAffine } from '../src/math/geometry'
import type { TransformDoc } from '../src/state/types'

describe('求值引擎：参照系语义', () => {
  it('纸面原轴：随图系跟着图形一起运动，局部坐标 = T⁻¹ 作用后的纸面坐标', () => {
    const doc = defaultDoc()
    const { steps } = evaluate(doc)
    for (let si = 1; si < steps.length; si++) {
      const op = doc.operations[si - 1]
      if (!op.enabled) continue
      for (const v of doc.vertices) {
        const local = steps[si].local[v.id]
        // 纸面上施加 T 时，随图系同步变为 T·L；验证内部一致性：frame · local == paper
        const reconstructed = applyAffine(steps[si].frame, local)
        const paper = steps[si].paper[v.id]
        expect(Math.abs(numToNumber(reconstructed.x) - numToNumber(paper.x))).toBeLessThan(1e-12)
        expect(Math.abs(numToNumber(reconstructed.y) - numToNumber(paper.y))).toBeLessThan(1e-12)
      }
    }
  })

  it('随图轴：点的局部坐标恒等于初始坐标，变化全部体现在纸面坐标上', () => {
    const doc = defaultDoc()
    const moving = {
      ...doc,
      operations: doc.operations.map((op) => ({ ...op, frame: 'moving' as const })),
    }
    const { steps } = evaluate(moving)
    const last = steps[steps.length - 1]
    let changedOnPaper = false
    for (const v of moving.vertices) {
      const local = last.local[v.id]
      const init = moving.vertices.find((x) => x.id === v.id)!.pos
      expect(Math.abs(numToNumber(local.x) - numToNumber(init.x))).toBeLessThan(1e-12)
      expect(Math.abs(numToNumber(local.y) - numToNumber(init.y))).toBeLessThan(1e-12)
      const paper = last.paper[v.id]
      if (Math.hypot(numToNumber(paper.x) - numToNumber(init.x), numToNumber(paper.y) - numToNumber(init.y)) > 1e-9) {
        changedOnPaper = true
      }
    }
    expect(changedOnPaper).toBe(true)
  })

  it('同一操作在两种参照系下纸面结果不同（体现"动了谁"）', () => {
    // 先绕原点转 90°，再沿"水平直线"翻转：
    // 纸面原轴 -> 沿纸面 x 轴翻转；随图轴 -> 沿转过去的局部 x 轴（即纸面 y 轴）翻转。
    // 平移在共轭下仍是平移（仿射恒等式），旋转/翻转才能暴露参照系差异。
    const build = (frame: 'paper' | 'moving'): TransformDoc => ({
      version: 1,
      title: '参照系对照',
      vertices: [
        { id: 'P', label: 'P', pos: { x: exactFromInt(2), y: exactFromInt(1) } },
      ],
      operations: [
        {
          kind: 'rotate', id: 'r1', label: '旋转', enabled: true, frame: 'paper',
          cx: '0', cy: '0', angle: '90',
        },
        {
          kind: 'reflect', id: 'f1', label: '翻转', enabled: true, frame,
          ax: '0', ay: '0', lineMode: 'angle', angle: '0', bx: '1', by: '0',
        },
      ],
      traceVertexId: null,
    })
    const paper = evaluate(build('paper'))
    const moving = evaluate(build('moving'))
    const pPaper = paper.steps[2].paper.P
    const pMoving = moving.steps[2].paper.P
    // 旋转后 (-1,2)：沿 x 轴翻 -> (-1,-2)；沿 y 轴翻 -> (1,2)
    expect(numToNumber(pPaper.x)).toBeCloseTo(-1, 10)
    expect(numToNumber(pPaper.y)).toBeCloseTo(-2, 10)
    expect(numToNumber(pMoving.x)).toBeCloseTo(1, 10)
    expect(numToNumber(pMoving.y)).toBeCloseTo(2, 10)
  })

  it('关闭的操作不改变状态', () => {
    const doc = defaultDoc()
    const off = {
      ...doc,
      operations: doc.operations.map((op) => ({ ...op, enabled: false })),
    }
    const { steps } = evaluate(off)
    const last = steps[steps.length - 1]
    for (const v of doc.vertices) {
      const init = doc.vertices.find((x) => x.id === v.id)!.pos
      const p = last.paper[v.id]
      expect(Math.abs(numToNumber(p.x) - numToNumber(init.x))).toBeLessThan(1e-12)
      expect(Math.abs(numToNumber(p.y) - numToNumber(init.y))).toBeLessThan(1e-12)
    }
  })

  it('重排操作只改变顺序，所有顶点 id 保持稳定（追踪不会连错点）', () => {
    const doc = defaultDoc()
    const before = evaluate(doc)
    const reordered = { ...doc, operations: [doc.operations[1], doc.operations[0]] }
    const after = evaluate(reordered)
    const idsBefore = doc.vertices.map((v) => v.id).sort()
    const idsAfter = reordered.vertices.map((v) => v.id).sort()
    expect(idsAfter).toEqual(idsBefore)
    // 次序改变后最终结果确实不同
    const v0 = doc.vertices[0].id
    const pb = before.steps[before.steps.length - 1].paper[v0]
    const pa = after.steps[after.steps.length - 1].paper[v0]
    const moved = Math.hypot(numToNumber(pb.x) - numToNumber(pa.x), numToNumber(pb.y) - numToNumber(pa.y))
    expect(moved).toBeGreaterThan(1e-9)
  })
})

describe('对照分析', () => {
  it('先翻再转与先转再翻：最终图不重合', () => {
    const a = sampleReflectThenRotate()
    const b = sampleRotateThenReflect()
    const r = compareDocs(a, evaluate(a), b, evaluate(b))
    expect(r.sameIndexCoincide).toBe(false)
    expect(r.geometricallyCoincide).toBe(false)
  })

  it('对称翻转：几何轮廓重合但顶点发生置换', () => {
    const doc = sampleSymmetricSwap()
    const r = compareDocs(doc, evaluate(doc), doc, evaluate(doc))
    expect(r.sameIndexCoincide).toBe(true)
    // 初始图与最终图自身对照：B、C 位置集合重合但编号对应被置换
    const evalRes = evaluate(doc)
    const init = evalRes.steps[0]
    const last = evalRes.steps[evalRes.steps.length - 1]
    const idB = doc.vertices[1].id
    const idC = doc.vertices[2].id
    // B 翻转后落在 C 的初始位置
    expect(Math.abs(numToNumber(last.paper[idB].x) - numToNumber(init.paper[idC].x))).toBeLessThan(1e-12)
    expect(Math.abs(numToNumber(last.paper[idB].y) - numToNumber(init.paper[idC].y))).toBeLessThan(1e-12)
    expect(Math.abs(numToNumber(last.paper[idC].x) - numToNumber(init.paper[idB].x))).toBeLessThan(1e-12)
  })

  it('相同文档逐点重合且置换为恒等', () => {
    const doc = sampleReflectThenRotate()
    const r = compareDocs(doc, evaluate(doc), doc, evaluate(doc))
    expect(r.sameIndexCoincide).toBe(true)
    expect(r.permutationIsIdentity).toBe(true)
  })

  it('顶点换位分析：对称翻转后 B、C 互换，点集仍重合', () => {
    const doc = sampleSymmetricSwap()
    const perm = analyzeVertexPermutation(doc, evaluate(doc))
    expect(perm.coincideAsSet).toBe(true)
    expect(perm.identity).toBe(false)
    const byLabel = Object.fromEntries(perm.entries.map((e) => [e.vertexLabel, e]))
    expect(byLabel.A.swapped).toBe(false)
    expect(byLabel.B.swapped).toBe(true)
    expect(byLabel.B.landsOnLabel).toBe('C')
    expect(byLabel.C.landsOnLabel).toBe('B')
  })

  it('顶点换位分析：次序调换后点集不重合', () => {
    const doc = sampleRotateThenReflect()
    const perm = analyzeVertexPermutation(doc, evaluate(doc))
    expect(perm.coincideAsSet).toBe(false)
  })
})
