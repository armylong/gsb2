import type { ClothProject, Stitch, StitchDir, Thread } from './types'

let seq = 0
function sid(prefix: string): string {
  seq += 1
  return `${prefix}-${seq}`
}

function stitch(holeId: number, dir: StitchDir, note?: string): Stitch {
  return { id: sid('s'), holeId, dir, ...(note ? { note } : undefined) }
}

function thread(id: string, name: string, color: string, stitches: Stitch[]): Thread {
  return { id, name, color, stitches }
}

/**
 * 练习一:基础平针(5 列 × 4 行,共 20 孔)。
 * 一根红线从头穿到尾,正反面严格交替;学生可以逐针回放,
 * 观察正面平针与反面"跳格"线段的对应关系。
 */
export function presetRunningStitch(): ClothProject {
  seq = 0
  const red = thread('t-red', '红线 · 平针', '#d8412f', [
    stitch(1, 'down'), // 1 扎下,线尾留在正面
    stitch(2, 'up'), // 2 挑上:反面 1→2
    stitch(3, 'down'), // 正面 2→3
    stitch(4, 'up'), // 反面 3→4
    stitch(5, 'down'), // 正面 4→5
    stitch(9, 'up'), // 反面 5→9(换行长跳)
    stitch(8, 'down'), // 正面 9→8(向右走改为向左,练习翻面左右关系)
    stitch(7, 'up'),
    stitch(6, 'down'),
    stitch(10, 'up'),
    stitch(11, 'down'),
    stitch(12, 'up'),
    stitch(13, 'down'),
  ])
  return {
    title: '练习一 · 平针走线(单线,正反面交替)',
    cols: 5,
    rows: 4,
    threads: [red],
    knots: [],
  }
}

/**
 * 练习二:两根线 + 扎结 + 一处待修冲突(5 列 × 4 行)。
 * - 蓝线与橙线在画面上相交,但只在 12 号孔显式扎结,才记录连接;
 * - 12 号孔被两根线、共四次穿过,用于练习"同孔多次"的读法;
 * - 蓝线第 5、6 针(11→16)故意同向,标红留待学生补针或改向接回去。
 */
export function presetTwoThreads(): ClothProject {
  seq = 100
  const blue = thread('t-blue', '蓝线 · 回针', '#2f6fd8', [
    stitch(2, 'down'),
    stitch(6, 'up'),
    stitch(7, 'down'),
    stitch(3, 'up'), // 蓝线在正面 7→3 长跨,与橙线画面相交但不打结
    stitch(11, 'down'),
    stitch(16, 'down', '原练习在此剪掉一小段,衔接待修'), // 5、6 针同向 → 冲突
    stitch(12, 'up'), // 反面 16→12
    stitch(12, 'down', '同孔再穿一次'),
    stitch(8, 'up'),
    stitch(4, 'down'),
  ])
  const orange = thread('t-orange', '橙线 · 轮廓', '#e8862a', [
    stitch(16, 'up'),
    stitch(12, 'down'),
    stitch(8, 'up'),
    stitch(12, 'down', '同孔第二次穿过'),
    stitch(16, 'up'),
    stitch(20, 'down'),
  ])
  return {
    title: '练习二 · 双线相交与扎结(含一处待修衔接)',
    cols: 5,
    rows: 4,
    threads: [blue, orange],
    knots: [
      {
        id: sid('k'),
        holeId: 12,
        threadIds: ['t-blue', 't-orange'],
        note: '约定在 12 号孔扎结',
      },
    ],
  }
}

export const PRESETS: Array<{ key: string; label: string; build: () => ClothProject }> = [
  { key: 'running', label: '练习一 · 平针走线', build: presetRunningStitch },
  { key: 'two', label: '练习二 · 双线与扎结', build: presetTwoThreads },
]
