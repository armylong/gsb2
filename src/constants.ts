import type { Manuscript, SimConfig, SlotDef, SlotKind } from './models'

/** 三个位置的容量规则:封面 1 份、正文配图 3 份、出处说明 2 份 */
export const SLOT_DEFS: Record<SlotKind, SlotDef> = {
  cover: {
    kind: 'cover',
    label: '封面',
    max: 1,
    accept: 'image',
    hint: '只收图片,限 1 份',
  },
  figure: {
    kind: 'figure',
    label: '正文配图',
    max: 3,
    accept: 'image',
    hint: '只收图片,最多 3 份',
  },
  credit: {
    kind: 'credit',
    label: '出处说明',
    max: 2,
    accept: 'text',
    hint: '只收文字说明,最多 2 份',
  },
}

export const SLOT_ORDER: SlotKind[] = ['cover', 'figure', 'credit']

export const DEFAULT_SIM_CONFIG: SimConfig = {
  chunkMs: 400,
  mode: 'none',
  failChunk: 1,
  totalChunks: 5,
}

export const MAX_CONCURRENT = 2

export const INITIAL_MANUSCRIPTS: Manuscript[] = [
  {
    id: 'ms_city',
    title: '《夜色里的城市书房》——深夜公共空间调查',
    entries: [],
  },
  {
    id: 'ms_noodle',
    title: '《巷口面馆二十年》——老店口述实录',
    entries: [],
  },
]

export const STORAGE_KEY = 'attachment-drill:v1'
