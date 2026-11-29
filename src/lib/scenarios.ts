/**
 * 两个内置教学范例。
 * 范例一：5 等分边界换到 3 等分 —— 旧边界 1/5、4/5 对不上新格线，
 *         精确看到 1/5（=3/15）与 1/3（=5/15）相差 2/15，绝不用小数糊弄。
 * 范例二：缩单位框会裁边 —— 固定实际染色面积，框从 1 缩到 3/4，
 *         竖选 [1/2, 7/8] 超出的 1/8 被裁，框内比例从 3/8 变成 1/3。
 */
import type { BoardState } from './board.ts'
import {
  frac, initialState, resizeFrame, selectGridRange, setDivisionKeep,
} from './board.ts'

export interface Scenario {
  key: string
  title: string
  guide: string[]
  steps: Array<{ state: BoardState; action: string }>
}

export function scenarioFiveToThree(): Scenario {
  const start = selectGridRange(initialState(), 'x', 1, 3) // 蓝选第 2~4 格，边界 1/5、4/5
  const changed = setDivisionKeep(start, 'x', 3)
  return {
    key: 'five-to-three',
    title: '范例一：5 等分的边界换到 3 等分',
    guide: [
      '蓝选原来占 5 等分中的连续 3 份，边界在 1/5 和 4/5（染色面积 3/5 不变）。',
      '把竖向等份数改成 3：旧边界对不上新格线，图上红虚线标出对不齐的边。',
      '看精确差：1/5 = 3/15，而最近的新格线是 1/3 = 5/15，相差 2/15；4/5 = 12/15 与 2/3 = 10/15 也相差 2/15。',
      '在弹窗里选"保留实际边界"（面积还是 3/5，只是不贴格线）或"改成整格"（吸附到新格线，面积随之改变）。',
      '注意：1/5 与 1/3 若写成小数都会约成 0.3，本工具只显示分数，两个量绝不会显示成一样。',
    ],
    steps: [
      { state: start, action: '5 等分，蓝选连续 3 份（1/5→4/5）' },
      { state: changed, action: '改成 3 等分，旧边界保留（红虚线提示对不齐）' },
    ],
  }
}

export function scenarioShrinkClip(): Scenario {
  let s = initialState()
  s = { ...s, cols: 4, rows: 2 }
  s = selectGridRange(s, 'x', 2, 3) // 蓝选 [1/2, 1]，再手动放宽到 7/8 演示超界
  s = { ...s, vBand: { lo: frac(1, 2), hi: frac(7, 8) } }
  s = selectGridRange(s, 'y', 0, 0) // 橙选下面一条 [0,1/2]
  const shrunk = resizeFrame(s, frac(3, 4), frac(1), 'fixed')
  return {
    key: 'shrink-clip',
    title: '范例二：缩单位框，固定面积会裁边',
    guide: [
      '单位框原来是 1×1。蓝选物理范围 [1/2, 7/8]，宽 3/8；橙选 [0, 1/2]。',
      '选择"固定实际染色面积"，把单位框宽度缩到 3/4：染色片本身不动。',
      '蓝选超出新框的部分（7/8 − 3/4 = 1/8）被裁掉，图上框外用斜线标出。',
      '框内蓝选宽变成 3/4 − 1/2 = 1/4，占新框比例 = (1/4)/(3/4) = 1/3；原来占 3/8。同一片、比例变了。',
      '交叠面积：原来 (3/8)×(1/2)=3/16；裁后 (1/4)×(1/2)=1/8。每一步的面积式都留在上方历史里。',
    ],
    steps: [
      { state: s, action: '单位框宽 1，蓝选 [1/2, 7/8]，橙选 [0, 1/2]' },
      { state: shrunk, action: '框宽缩到 3/4（固定面积），蓝选 1/8 被裁到框外' },
    ],
  }
}

export const SCENARIOS: Scenario[] = [scenarioFiveToThree(), scenarioShrinkClip()]
