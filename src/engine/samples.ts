import type { PatternDoc, Stitch, StitchKind } from './types'
import { stitch } from './stitch'

function m(kinds: StitchKind[]): Stitch[] {
  return kinds.map(stitch)
}

/**
 * 样图一: 往返织(片织)
 * 边针每侧 1 针, 花样默认重复 2 份, 起针 14。
 * 第 3 行每份花样吃 6 吐 7(净加 1, 14 -> 16),
 * 第 4 行每份吃 7 吐 6(净减 1, 16 -> 14),
 * 每行行前针数都恰好够吃, 是一份合法样例。
 */
const flatDoc: PatternDoc = {
  id: 'flat-demo',
  name: '往返织样图 · 花叶针',
  mode: 'flat',
  castOn: 14,
  repeat: 2,
  edge: 1,
  rows: [
    {
      id: 'f1',
      motif: m(['K', 'P', 'DEC', 'K', 'INC']), // 吃 6 吐 6
    },
    {
      id: 'f2',
      motif: m(['P', 'K', 'INC', 'P', 'DEC']), // 吃 6 吐 6, 反面从右往左读
    },
    {
      id: 'f3',
      motif: m(['INC', 'K', 'K', 'DEC', 'INC']), // 吃 6 吐 7, 每份净加 1
    },
    {
      id: 'f4',
      motif: m(['K', 'K', 'K', 'DEC', 'K', 'K']), // 吃 7 吐 6, 每份净减 1
    },
    {
      id: 'f5',
      motif: m(['K', 'K', 'DEC', 'INC', 'K']), // 吃 6 吐 6
    },
    {
      id: 'f6',
      motif: m(['P', 'K', 'INC', 'DEC', 'K']), // 吃 6 吐 6
    },
  ],
}

/**
 * 样图二: 顺向织(圈织)
 * 边针每侧 1 针, 花样重复 3 份, 起针 20, 每行都从左向右读。
 * 每份花样 5 格, 含一个加针一个并针, 吃 6 吐 6。
 */
const circularDoc: PatternDoc = {
  id: 'circular-demo',
  name: '顺向织样图 · 圈织菱纹',
  mode: 'circular',
  castOn: 20,
  repeat: 3,
  edge: 1,
  rows: [
    {
      id: 'c1',
      motif: m(['K', 'INC', 'K', 'DEC', 'P']),
    },
    {
      id: 'c2',
      motif: m(['K', 'K', 'DEC', 'P', 'INC']),
    },
    {
      id: 'c3',
      motif: m(['P', 'INC', 'K', 'K', 'DEC']),
    },
    {
      id: 'c4',
      motif: m(['K', 'DEC', 'INC', 'K', 'P']),
    },
  ],
}

/**
 * 练习稿: 第一行每份花样吃 6 吐 5(净减 1, 14 -> 12),
 * 第二行却仍按每份吃 8 针设计: 第 1 份放得下, 第 2 份塞不下,
 * 用于练习核对「下一行对不上」的情况; 第三行针数链重新对上。
 */
const practiceDoc: PatternDoc = {
  id: 'practice-broken',
  name: '练习稿 · 下一行对不上',
  mode: 'flat',
  castOn: 14,
  repeat: 2,
  edge: 1,
  rows: [
    {
      id: 'b1',
      motif: m(['K', 'DEC', 'K', 'K', 'K']), // 吃 6 吐 5, 每份净减 1
    },
    {
      id: 'b2',
      motif: m(['K', 'K', 'DEC', 'K', 'INC', 'K', 'K']), // 吃 8 吐 7: 第 2 份塞不下
    },
    {
      id: 'b3',
      motif: m(['K', 'P', 'DEC', 'K', 'INC', 'K']), // 吃 7 吐 7, 与上一行实际产出对上
    },
  ],
}

export const SAMPLE_DOCS: PatternDoc[] = [flatDoc, circularDoc, practiceDoc]

export function getDoc(id: string): PatternDoc {
  const doc = SAMPLE_DOCS.find((d) => d.id === id)
  if (!doc) throw new Error(`unknown doc: ${id}`)
  return doc
}
