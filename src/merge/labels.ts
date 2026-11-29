/** 自动块原因 / 冲突类型的中文解释，直接面向练习者 */
import type { AutoReason, ConflictKind } from './types'

export const autoReasonLabels: Record<AutoReason, { label: string; hint: string }> = {
  unchanged: { label: '未改动', hint: '三方内容一致，原样保留。' },
  'ours-modified': { label: '仅左侧分支修改', hint: '另一侧没有动这段，修改已自动纳入合并稿。' },
  'theirs-modified': { label: '仅右侧分支修改', hint: '另一侧没有动这段，修改已自动纳入合并稿。' },
  'ours-deleted': { label: '仅左侧分支删除', hint: '另一侧没有动这段，删除已自动生效。' },
  'theirs-deleted': { label: '仅右侧分支删除', hint: '另一侧没有动这段，删除已自动生效。' },
  'delete-clean': { label: '两边都删除', hint: '两侧都删了同一段，自动接受删除。' },
  'same-change-both': { label: '两边做了相同修改', hint: '两侧修改内容完全一致，去重后保留一份。' },
  'ours-inserted': { label: '仅左侧分支新增', hint: '另一侧在该位置没有新增，已自动纳入。' },
  'theirs-inserted': { label: '仅右侧分支新增', hint: '另一侧在该位置没有新增，已自动纳入。' },
  'insert-same-both': { label: '两边新增了相同内容', hint: '两侧在同一位置新增的内容一致，去重后保留一份。' },
  'insert-adjacent': { label: '相邻位置各自新增', hint: '两边新增挂在不同锚点上，按原文顺序自动拼合，无需人工判断。' },
}

export const conflictKindLabels: Record<ConflictKind, { label: string; hint: string }> = {
  'modify-modify': {
    label: '双方修改不一致',
    hint: '同一段落两边都改了，且改完的内容不同，需要人工决定保留哪一份或手工融合。',
  },
  'delete-modify': {
    label: '一边删除、一边修改',
    hint: '一侧认为该段应删除，另一侧还在继续修改。请先了解删除背景再决定，不能静默接受任何一边。',
  },
  'insert-clash': {
    label: '同一位置新增了不同内容',
    hint: '两侧在同一个锚点后各自加入了不同段落，需要人工选择、拼合或改写。',
  },
}
