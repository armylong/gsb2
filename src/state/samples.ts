// 内置的、可随时重新打开的过程样例（要求6）。
// id 全部固定写死，保证重新打开后追踪、对照的引用不会断。
import type { Operation, TransformDoc, Vertex } from './types'
import { ptInt } from '../math/geometry'

const v = (id: string, label: string, x: number, y: number): Vertex => ({ id, label, pos: ptInt(x, y) })

const reflectX = (id: string, label: string): Operation => ({
  kind: 'reflect', id, label, enabled: true, frame: 'paper',
  ax: '0', ay: '0', lineMode: 'angle', angle: '0', bx: '1', by: '0',
})

const rotate90 = (id: string, label: string): Operation => ({
  kind: 'rotate', id, label, enabled: true, frame: 'paper',
  cx: '0', cy: '0', angle: '90',
})

const reflectY = (id: string, label: string): Operation => ({
  kind: 'reflect', id, label, enabled: true, frame: 'paper',
  ax: '0', ay: '0', lineMode: 'angle', angle: '90', bx: '0', by: '1',
})

const triangle = (prefix: string): Vertex[] => [
  v(`${prefix}-A`, 'A', 1, 1),
  v(`${prefix}-B`, 'B', 3, 1),
  v(`${prefix}-C`, 'C', 2, 3),
]

/** 样例一：先沿 x 轴翻转，再绕原点转 90°。 */
export const sampleReflectThenRotate = (): TransformDoc => ({
  version: 1,
  title: '样例1 · 先翻转再旋转',
  vertices: triangle('s1'),
  operations: [
    reflectX('s1-op1', '沿 x 轴翻转'),
    rotate90('s1-op2', '绕原点旋转 90°'),
  ],
  traceVertexId: null,
})

/** 样例二：同样两个操作，调换次序。与样例一并排即可看到最终图不重合。 */
export const sampleRotateThenReflect = (): TransformDoc => ({
  version: 1,
  title: '样例2 · 先旋转再翻转',
  vertices: triangle('s2'),
  operations: [
    rotate90('s2-op1', '绕原点旋转 90°'),
    reflectX('s2-op2', '沿 x 轴翻转'),
  ],
  traceVertexId: null,
})

/** 样例三：等腰三角形沿对称轴翻转——轮廓逐点集合重合，但 B、C 两个顶点互换。 */
export const sampleSymmetricSwap = (): TransformDoc => ({
  version: 1,
  title: '样例3 · 轮廓重合但顶点换位',
  vertices: [
    v('s3-A', 'A', 0, 1),
    v('s3-B', 'B', -1, -1),
    v('s3-C', 'C', 1, -1),
  ],
  operations: [
    reflectY('s3-op1', '沿 y 轴（对称轴）翻转'),
  ],
  traceVertexId: null,
})

export interface SampleEntry {
  key: string
  description: string
  build: () => TransformDoc
}

export const builtinSamples: SampleEntry[] = [
  {
    key: 'reflect-then-rotate',
    description: '先沿 x 轴翻转，再绕原点转 90°——课堂开场用例',
    build: sampleReflectThenRotate,
  },
  {
    key: 'rotate-then-reflect',
    description: '同样两个操作调换次序，与样例1并排对照',
    build: sampleRotateThenReflect,
  },
  {
    key: 'symmetric-swap',
    description: '沿对称轴翻转：图形轮廓重合，对应顶点已经换位',
    build: sampleSymmetricSwap,
  },
]
