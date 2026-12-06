// 内置练习：
//  ex1 —— 一段两遍换结尾（第一房 7–8，第二房 9–10）
//  ex2 —— 外层两遍换结尾 + 共同段里带一段无换结尾的内层反复（3–4）

import type { Mark, Measure } from './types'

export interface Exercise {
  id: string
  name: string
  tagline: string
  build: () => { measures: Measure[]; marks: Mark[] }
}

function measuresFromLabels(prefix: string, labels: string[]): Measure[] {
  return labels.map((label, i) => ({ id: `${prefix}-m${i + 1}`, label }))
}

export const EXERCISES: Exercise[] = [
  {
    id: 'ex1',
    name: '练习一 · 两遍换结尾',
    tagline: '10 个小节：1–6 共同，第一房 7–8，第二房 9–10',
    build: () => ({
      measures: measuresFromLabels('ex1', ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']),
      marks: [
        {
          id: 'ex1-v1',
          kind: 'volta',
          name: '两遍换结尾',
          startId: 'ex1-m1',
          firstStartId: 'ex1-m7',
          firstEndId: 'ex1-m8',
          secondStartId: 'ex1-m9',
          secondEndId: 'ex1-m10',
        },
      ],
    }),
  },
  {
    id: 'ex2',
    name: '练习二 · 内层反复',
    tagline: '11 个小节：外层换结尾，共同段 2–5 内藏 3–4 的简单反复',
    build: () => ({
      measures: measuresFromLabels('ex2', ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']),
      marks: [
        {
          id: 'ex2-v1',
          kind: 'volta',
          name: '外层换结尾',
          startId: 'ex2-m2',
          firstStartId: 'ex2-m6',
          firstEndId: 'ex2-m7',
          secondStartId: 'ex2-m8',
          secondEndId: 'ex2-m9',
        },
        {
          id: 'ex2-r1',
          kind: 'repeat',
          name: '内层反复',
          startId: 'ex2-m3',
          endId: 'ex2-m4',
        },
      ],
    }),
  },
  {
    id: 'blank',
    name: '空白画布',
    tagline: '8 个编号小节，自己挑反复起点与终点',
    build: () => ({
      measures: measuresFromLabels('blank', ['1', '2', '3', '4', '5', '6', '7', '8']),
      marks: [],
    }),
  },
]

export function buildExercise(id: string): { measures: Measure[]; marks: Mark[] } {
  const ex = EXERCISES.find((e) => e.id === id) ?? EXERCISES[0]
  // 深拷贝，避免编辑动作污染内置定义。
  return structuredClone(ex.build())
}
