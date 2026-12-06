// 组件与打印共用的文案 / 派生信息。

import type { FrameSnap, Mark, Step, Transition } from './types'
import { markColor } from './validation'

export function frameLabel(f: FrameSnap): string {
  if (f.kind === 'repeat') {
    return `「${f.name}」第 ${f.pass}/${f.total} 圈`
  }
  const phase =
    f.phase === 'first' ? ' · 第一房' : f.phase === 'second' ? ' · 第二房' : ' · 共同段'
  return `「${f.name}」第 ${f.pass}/${f.total} 遍${phase}`
}

export function frameShort(f: FrameSnap): string {
  if (f.kind === 'repeat') return `内返${f.pass}/${f.total}圈`
  if (f.phase === 'first') return `第${f.pass}遍·一房`
  if (f.phase === 'second') return `第${f.pass}遍·二房`
  return `第${f.pass}遍·共同`
}

export type ReadOnceReason =
  | { kind: 'ending'; text: string }
  | { kind: 'outside'; text: string }

/** 某个只出现一次的小节，解释它为什么只读一次（用于打印清单）。 */
export function readOnceReason(step: Step): ReadOnceReason {
  const voltaFrame = [...step.frames].reverse().find((f) => f.kind === 'volta')
  if (voltaFrame?.phase === 'first') {
    return { kind: 'ending', text: `只在「${voltaFrame.name}」第一房出现（第二遍跳过）` }
  }
  if (voltaFrame?.phase === 'second') {
    return { kind: 'ending', text: `只在「${voltaFrame.name}」第二房出现（第一遍不走这里）` }
  }
  if (step.frames.length === 0) {
    return { kind: 'outside', text: '在所有反复记号之外，顺读一次' }
  }
  // 理论上不会到达：位于简单反复/共同段的小节都会出现多次。
  return { kind: 'outside', text: '按展开结果只读一次' }
}

export function colorOfMark(marks: Mark[], markId?: string): string {
  return markId ? markColor(marks, markId) : '#8a8175'
}

/** 打印用日期（中文）。 */
export function todayLabel(): string {
  const d = new Date()
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

/** 展开条 / 打印顺序里连接符的短文案（完整说明在 Transition.text）。 */
export function connectorShort(t: Transition, labelOf: (id: string) => string): string {
  const from = t.fromMeasureId ? labelOf(t.fromMeasureId) : ''
  const to = t.toMeasureId ? labelOf(t.toMeasureId) : ''
  switch (t.kind) {
    case 'repeat-jump':
      return `↩ ${from}→${to} 反复`
    case 'volta-jump':
      return `↩ ${from}→${to} 第2遍`
    case 'volta-skip':
      return `⤳ 跳过第一房 →${to}`
    default:
      return '→'
  }
}
