import type { Stitch, StitchKind } from './types'

interface StitchMeta {
  stitch: Stitch
  /** 格子里显示的字符 */
  glyph: string
  /** 名称 */
  label: string
  /** 一句话说明 */
  hint: string
  /** 主题色 */
  color: string
}

const DEF: Record<StitchKind, Omit<StitchMeta, 'stitch'>> = {
  K: {
    glyph: '│',
    label: '下针',
    hint: '吃 1 针, 吐 1 针',
    color: '#4b6bfb',
  },
  P: {
    glyph: '─',
    label: '上针',
    hint: '吃 1 针, 吐 1 针',
    color: '#7c8db5',
  },
  INC: {
    glyph: '加',
    label: '加一针',
    hint: '只占一格: 吃 1 针, 吐 2 针(行后多一针)',
    color: '#16a34a',
  },
  DEC: {
    glyph: '并',
    label: '两针并一针',
    hint: '只占一格却吃掉 2 针, 吐 1 针(行后少一针)',
    color: '#dc2626',
  },
}

export function stitch(kind: StitchKind): Stitch {
  const base: Record<StitchKind, Stitch> = {
    K: { kind: 'K', consumes: 1, produces: 1 },
    P: { kind: 'P', consumes: 1, produces: 1 },
    INC: { kind: 'INC', consumes: 1, produces: 2 },
    DEC: { kind: 'DEC', consumes: 2, produces: 1 },
  }
  return { ...base[kind] }
}

export const STITCH_META: Record<StitchKind, StitchMeta> = Object.fromEntries(
  (Object.keys(DEF) as StitchKind[]).map((kind) => [
    kind,
    { ...DEF[kind], stitch: stitch(kind) },
  ]),
) as Record<StitchKind, StitchMeta>

export const STITCH_KINDS = Object.keys(STITCH_META) as StitchKind[]
