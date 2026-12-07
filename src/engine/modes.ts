import type { ExprNode } from './types'
import type { AnchorOverride } from './fill'
import { OutOfSheetError, formulaText, refOccurrences, translateAst } from './formula'

export type AnchorMode = 'relative' | 'row' | 'col' | 'both'

export const ANCHOR_MODES: { mode: AnchorMode; label: string; sample: string; hint: string }[] = [
  { mode: 'relative', label: '都不锁', sample: 'A1', hint: '行和列都跟着走' },
  { mode: 'row', label: '锁行', sample: 'A$1', hint: '行不动，列跟着走' },
  { mode: 'col', label: '锁列', sample: '$A1', hint: '列不动，行跟着走' },
  { mode: 'both', label: '行列全锁', sample: '$A$1', hint: '怎么拖都不动' },
]

export function overrideMapFor(ast: ExprNode, mode: AnchorMode): Map<number, AnchorOverride> {
  const flags: AnchorOverride =
    mode === 'relative'
      ? { absRow: false, absCol: false }
      : mode === 'row'
        ? { absRow: true, absCol: false }
        : mode === 'col'
          ? { absRow: false, absCol: true }
          : { absRow: true, absCol: true }
  const map = new Map<number, AnchorOverride>()
  for (const occ of refOccurrences(ast)) map.set(occ.index, flags)
  return map
}

/** 把整条公式的所有引用统一换成某一种固定方式，再假装向右/下平移 */
export function translatedInMode(
  ast: ExprNode,
  mode: AnchorMode,
  dr: number,
  dc: number,
): { ok: true; text: string } | { ok: false; text: string } {
  try {
    const next = translateAst(ast, dr, dc, overrideMapFor(ast, mode))
    return { ok: true, text: formulaText(next) }
  } catch (e) {
    return { ok: false, text: e instanceof OutOfSheetError ? '越出纸面' : '无法平移' }
  }
}
