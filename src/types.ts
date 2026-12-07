// 时间内部统一用秒, 流量内部统一用 mL/s, 显示层再做单位换算
export interface Point {
  t: number // 秒
  v: number // mL/s
}

export interface Gap {
  id: string
  start: number // 秒
  end: number // 秒
  note?: string
}

export interface Series {
  id: string
  name: string
  color: string
  points: Point[] // 按 t 升序
  gaps: Gap[]
}

export type Hypothesis = 'linear' | 'step'

export type SegmentStatus = 'ok' | 'backfilled' | 'unknown'

export interface Segment {
  start: number // 秒
  end: number // 秒
  status: SegmentStatus
  /** 折线(梯形)假设下的贡献 mL, 无法判断为 null */
  linear: number | null
  /** 阶梯(左端矩形)假设下的贡献 mL, 无法判断为 null */
  step: number | null
  /** 该段落在哪个缺测区间里(若有) */
  gapId?: string
}

export interface Selection {
  start: number
  end: number
}

export const HYP_LABEL: Record<Hypothesis, string> = {
  linear: '折线(线性插值)',
  step: '阶梯(保持到下一次)',
}
