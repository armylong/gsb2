import type { LineDef } from '../types'

/**
 * 虚构城市「青岚市」公交网络（活动内置，全部为虚构线路与价格）。
 *
 * L101 分区计价线：按上车站与下车站跨越的分区数查表。
 * L202 固定车费线（一票制）：无论坐几站都是 ¥6。
 * L303 普通社区线（一票制 ¥1）：不参与换乘优惠，可在优惠链中间出现至多一程。
 */

export const DAILY_CAP = 12
export const TRANSFER_WINDOW_SEC = 60 * 60 // 60 分钟（含整点）
export const TRANSFER_REDUCTION = 1 // 换乘减免 ¥1
export const MAX_ORDINARY_INTERVENING = 1 // 两优惠程之间最多允许 1 程普通线

export const RULE_TEXT = {
  transferClauseId: 'T-60',
  transferTitle: '换乘优惠 T-60（60 分钟含整点 · 减免 ¥1）',
  transferRule:
    '持同一青岚卡，自上一程「参与优惠线路」的实际下车时刻起算，60 分钟内（Δt ≤ 60分00秒，恰好 60 分钟也算）换乘至 101 路或 202 路，本程减免 ¥1.00；优惠后票价不足减免额时按 0 元计。',
  chainRule:
    '优惠链中两程优惠线路之间，允许插入至多 1 程不参与优惠的普通线路（303 路）；该普通程不享受减免、不作为优惠计时锚点，也不中断优惠链。计时起点始终是上一优惠程的「实际下车时间」（补录/更正后的时间会立即参与重算）。',
  capClauseId: 'C-DAY',
  capTitle: '单日封顶 C-DAY（每卡每归账日上限 ¥12）',
  capRule:
    '同一卡号按「上车时间所在日期」归账，每个归账日所有行程最终实付累计上限 ¥12.00。某程优惠后金额会使当日累计超过上限时，该程只收距上限的差额，差额以「封顶调减」列示；若累计已达上限，后续行程应收为 ¥0。',
  midnightRule:
    '跨午夜时仍在同一趟车上（上车在当日、下车在次日），整程按上车日归账并占用上车日封顶额度；次日 00:00 之后新上的车属于新归账日，封顶重新累计。换乘时限按真实时间戳连续计算，不受跨日影响。',
  pairingRule:
    '系统按卡号把记录按时间排序（同一时刻可人工调整先后），用「上车端 → 下车端」状态机配对成乘车区段，且要求上下车属于同一条线路。每条原始记录最多被一个行程使用一次；配不上对的记录保留为「待处理」，不产生收费。',
  duplicateRule:
    '对账时同一原始刷卡/上下车记录只能对应一笔计费依据；运营商账单中若有多笔扣款引用同一原记录，标记为「重复扣费」，核对时只认一笔。'
}

export const LINES: LineDef[] = [
  {
    id: 'L101',
    code: '101',
    name: '青岚环线',
    fullName: '101路 · 青岚环线（分区计价）',
    fareMode: 'zone',
    zoneFareTable: { 0: 2, 1: 3, 2: 5 },
    participatesTransfer: true,
    accent: '#0f766e',
    accentSoft: '#ccfbf1',
    ruleNote: '分区计价：同区 ¥2；跨 1 个分区 ¥3；跨 2 个分区 ¥5。',
    stops: [
      { id: 'L101-S1', name: '东港码头', zone: 1 },
      { id: 'L101-S2', name: '旧码头', zone: 1 },
      { id: 'L101-S3', name: '中心广场', zone: 1 },
      { id: 'L101-S4', name: '市立医院', zone: 2 },
      { id: 'L101-S5', name: '大学城', zone: 2 },
      { id: 'L101-S6', name: '科技园', zone: 3 },
      { id: 'L101-S7', name: '西山口', zone: 3 }
    ]
  },
  {
    id: 'L202',
    code: '202',
    name: '机场快线',
    fullName: '202路 · 机场快线（固定车费）',
    fareMode: 'flat',
    flatFare: 6,
    participatesTransfer: true,
    accent: '#4338ca',
    accentSoft: '#e0e7ff',
    ruleNote: '一票制：无论乘坐几站，每程固定 ¥6。',
    stops: [
      { id: 'L202-S1', name: '火车站', zone: 0 },
      { id: 'L202-S2', name: '会展中心', zone: 0 },
      { id: 'L202-S3', name: '空港T2', zone: 0 },
      { id: 'L202-S4', name: '空港T3', zone: 0 }
    ]
  },
  {
    id: 'L303',
    code: '303',
    name: '社区微循环',
    fullName: '303路 · 社区微循环（普通线路 · 不参与换乘优惠）',
    fareMode: 'flat',
    flatFare: 1,
    participatesTransfer: false,
    accent: '#b45309',
    accentSoft: '#fef3c7',
    ruleNote: '一票制 ¥1；普通线路，不享受换乘优惠，可在两程优惠线路之间出现至多一程。',
    stops: [
      { id: 'L303-S1', name: '中心广场', zone: 0 },
      { id: 'L303-S2', name: '文化馆', zone: 0 },
      { id: 'L303-S3', name: '柳岸小区', zone: 0 },
      { id: 'L303-S4', name: '公园南门', zone: 0 }
    ]
  }
]

const lineMap = new Map(LINES.map((l) => [l.id, l]))
export function getLine(id: string): LineDef {
  const l = lineMap.get(id)
  if (!l) throw new Error(`未知线路: ${id}`)
  return l
}
export function getStop(lineId: string, stopId: string) {
  const line = getLine(lineId)
  const s = line.stops.find((x) => x.id === stopId)
  if (!s) throw new Error(`线路 ${lineId} 上未知站点: ${stopId}`)
  return s
}
export function lineCode(id: string): string {
  return lineMap.get(id)?.code ?? id
}
