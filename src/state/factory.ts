// 构造默认文档、操作与顶点的工厂。
import type { Operation, TransformDoc, Vertex } from './types'
import { newId } from './engine'
import { ptInt } from '../math/geometry'

export const createVertex = (label: string, x: number, y: number): Vertex => ({
  id: newId(),
  label,
  pos: ptInt(x, y),
})

let opSeq = 0
const nextName = (prefix: string): string => {
  opSeq += 1
  return `${prefix}${opSeq}`
}

export const makeTranslate = (): Operation => ({
  kind: 'translate',
  id: newId(),
  label: nextName('平移 '),
  enabled: true,
  frame: 'paper',
  dx: '2',
  dy: '0',
})

export const makeRotate = (): Operation => ({
  kind: 'rotate',
  id: newId(),
  label: nextName('旋转 '),
  enabled: true,
  frame: 'paper',
  cx: '0',
  cy: '0',
  angle: '90',
})

export const makeReflect = (): Operation => ({
  kind: 'reflect',
  id: newId(),
  label: nextName('翻转 '),
  enabled: true,
  frame: 'paper',
  ax: '0',
  ay: '0',
  lineMode: 'angle',
  angle: '0',
  bx: '1',
  by: '0',
})

export const makeOperation = (kind: Operation['kind']): Operation => {
  if (kind === 'translate') return makeTranslate()
  if (kind === 'rotate') return makeRotate()
  return makeReflect()
}

export const defaultDoc = (): TransformDoc => ({
  version: 1,
  title: '未命名练习',
  vertices: [
    createVertex('A', 1, 1),
    createVertex('B', 3, 1),
    createVertex('C', 2, 3),
  ],
  operations: [
    {
      kind: 'reflect',
      id: newId(),
      label: '翻转（沿 x 轴）',
      enabled: true,
      frame: 'paper',
      ax: '0', ay: '0',
      lineMode: 'angle',
      angle: '0', bx: '1', by: '0',
    },
    {
      kind: 'rotate',
      id: newId(),
      label: '旋转 90°',
      enabled: true,
      frame: 'paper',
      cx: '0', cy: '0', angle: '90',
    },
  ],
  traceVertexId: null,
})
