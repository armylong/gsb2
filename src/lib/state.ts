/**
 * 页面状态与内置样例。
 *
 * 两个样张共用同一个编号；A、B 各自有标签宽、打印精度、留白，
 * 默认的「精度对照例」除打印精度外完全相同，用来复现同一张版式从可读到不可读。
 */

import type { LabelSpec } from './layout'

export type CardId = 'A' | 'B'

export interface CardSpec extends LabelSpec {}

export interface ProofState {
  code: string
  a: CardSpec
  b: CardSpec
  exportTarget: CardId
}

export const DEFAULT_STATE: ProofState = {
  code: '00127735',
  a: { widthMm: 30, dpi: 300, marginMm: 3 },
  b: { widthMm: 30, dpi: 150, marginMm: 3 },
  exportTarget: 'A',
}

/** 内置的精度对照例：除打印精度外，宽度与留白完全一致。 */
export const RESOLUTION_PAIR: ProofState = {
  code: '001277350012',
  a: { widthMm: 32, dpi: 300, marginMm: 3 },
  b: { widthMm: 32, dpi: 150, marginMm: 3 },
  exportTarget: 'A',
}

export const STORAGE_KEY = 'exhibit-barcode-proof/v1'

export function loadState(): ProofState {
  if (typeof window === 'undefined') return DEFAULT_STATE
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_STATE
    const parsed = JSON.parse(raw) as Partial<ProofState>
    if (typeof parsed.code !== 'string') return DEFAULT_STATE
    const clampCard = (card: Partial<CardSpec> | undefined, fallback: CardSpec): CardSpec => ({
      widthMm: Number(card?.widthMm) || fallback.widthMm,
      dpi: Number(card?.dpi) || fallback.dpi,
      marginMm: Number(card?.marginMm) || fallback.marginMm,
    })
    return {
      code: parsed.code,
      a: clampCard(parsed.a, DEFAULT_STATE.a),
      b: clampCard(parsed.b, DEFAULT_STATE.b),
      exportTarget: parsed.exportTarget === 'B' ? 'B' : 'A',
    }
  } catch {
    return DEFAULT_STATE
  }
}

export function saveState(state: ProofState): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // 隐私模式下 localStorage 可能不可写，页面功能不依赖它
  }
}

/** A、B 是否只在打印精度上不同（宽度与留白相同）。 */
export function differsOnlyInDpi(a: CardSpec, b: CardSpec): boolean {
  return a.widthMm === b.widthMm && a.marginMm === b.marginMm && a.dpi !== b.dpi
}
