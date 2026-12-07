import { Series } from './types'

export interface Sample {
  id: string
  name: string
  description: string
  series: Series[]
}

let gid = 0
const gap = (start: number, end: number, note?: string) => ({
  id: `g${++gid}`,
  start,
  end,
  note,
})

/** 内置样例: 覆盖不等间隔、折线拐点、缺测段、双仪器独立取样 */
export const SAMPLES: Sample[] = [
  {
    id: 'kinks',
    name: '样例1 · 不等间隔 + 明显拐点',
    description: '单条出水量曲线, 读数间隔随手记, 中途有几次流量突变(拐点)。',
    series: [
      {
        id: 'A',
        name: '量筒 A',
        color: '#2563eb',
        points: [
          { t: 0, v: 12 },
          { t: 7, v: 12.5 },
          { t: 23, v: 30 },
          { t: 31, v: 28 },
          { t: 55, v: 6 },
          { t: 90, v: 6.5 },
          { t: 97, v: 40 },
          { t: 140, v: 38 },
          { t: 150, v: 10 },
        ],
        gaps: [],
      },
    ],
  },
  {
    id: 'missing',
    name: '样例2 · 含缺测段(仪器休息)',
    description: '中段 40s~75s 仪器休息没有记录; 把选区拖进这一段会看到"无法判断"。',
    series: [
      {
        id: 'A',
        name: '量筒 A',
        color: '#2563eb',
        points: [
          { t: 0, v: 20 },
          { t: 12, v: 22 },
          { t: 40, v: 25 },
          { t: 75, v: 18 },
          { t: 90, v: 18.5 },
          { t: 130, v: 30 },
        ],
        gaps: [gap(40, 75, '仪器休息')],
      },
    ],
  },
  {
    id: 'backfill',
    name: '样例3 · 缺测后补录',
    description: '同一段缺测, 但中途补录了两个读数, 缺测段变为"补录估算"并计入合计。',
    series: [
      {
        id: 'A',
        name: '量筒 A',
        color: '#2563eb',
        points: [
          { t: 0, v: 20 },
          { t: 12, v: 22 },
          { t: 40, v: 25 },
          { t: 52, v: 24 },
          { t: 63, v: 21 },
          { t: 75, v: 18 },
          { t: 90, v: 18.5 },
          { t: 130, v: 30 },
        ],
        gaps: [gap(40, 75, '仪器休息, 已补录')],
      },
    ],
  },
  {
    id: 'dual',
    name: '样例4 · 双仪器独立取样',
    description: '两条曲线各自按自己的时刻取样, 共用同一选区, 悬停可并排查同一时刻读数。',
    series: [
      {
        id: 'A',
        name: '量筒 A',
        color: '#2563eb',
        points: [
          { t: 0, v: 15 },
          { t: 18, v: 26 },
          { t: 45, v: 26 },
          { t: 70, v: 8 },
          { t: 120, v: 9 },
        ],
        gaps: [gap(45, 70, 'A 漏记')],
      },
      {
        id: 'B',
        name: '量筒 B',
        color: '#dc2626',
        points: [
          { t: 5, v: 10 },
          { t: 30, v: 14 },
          { t: 60, v: 33 },
          { t: 66, v: 31 },
          { t: 100, v: 12 },
          { t: 125, v: 12 },
        ],
        gaps: [],
      },
    ],
  },
]
