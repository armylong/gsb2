// 两栏对比：找出窄栏中第一个被挤到下一行的词，并标注它的断点来源。

import type { LayoutResult } from './types'

export interface TokenLineInfo {
  tokenId: string
  lineIndex: number
  /** 该词在本行是否被行尾连字符断开 */
  splitHere: boolean
}

export function tokenLineMap(layout: LayoutResult): Map<string, TokenLineInfo> {
  const map = new Map<string, TokenLineInfo>()
  for (const line of layout.lines) {
    for (const f of line.fragments) {
      const existing = map.get(f.tokenId)
      const splitHere = f.hyphen !== 'none'
      if (!existing) {
        map.set(f.tokenId, { tokenId: f.tokenId, lineIndex: line.index, splitHere })
      } else if (splitHere) {
        existing.splitHere = true
      }
    }
  }
  return map
}

export interface PushDiff {
  tokenId: string
  wideLine: number
  narrowLine: number
  /** 被挤下行时使用的断点来源（若发生断词） */
  origin?: string
  hard?: boolean
}

/**
 * 以宽栏为基准，按 token 首次出现的行序比较，
 * 返回窄栏里第一个行号变大的词（即“第一个被挤到下一行”的词）。
 */
export function firstPushed(
  wide: LayoutResult,
  narrow: LayoutResult,
): PushDiff | null {
  const wMap = tokenLineMap(wide)
  const nMap = tokenLineMap(narrow)
  let best: PushDiff | null = null

  for (const [tokenId, info] of wMap) {
    const n = nMap.get(tokenId)
    if (!n) continue
    if (n.lineIndex > info.lineIndex) {
      if (!best || info.lineIndex < best.wideLine) {
        const narrowLine = narrow.lines[n.lineIndex]
        const splitFrag = narrowLine?.fragments.find(
          (f) => f.tokenId === tokenId && f.hyphen !== 'none',
        )
        best = {
          tokenId,
          wideLine: info.lineIndex,
          narrowLine: n.lineIndex,
          origin: splitFrag?.origin,
          hard: splitFrag?.hyphen === 'hard',
        }
      }
    }
  }
  return best
}
