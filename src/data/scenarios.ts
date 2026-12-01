import type { Scenario } from '../types'

/**
 * 内置虚构样例（青岚市，全部人物/线路/价格均为虚构，仅用于科普演习）。
 *
 * boundary —— 换乘时限卡点：普通线夹在中间仍有效；恰好 60:00 生效，60:01 不生效。
 * cap      —— 单日封顶差额 + 跨午夜按上车日归账 + 次日重新计封顶。
 * dispute  —— 模拟争议行程：缺下车、刷卡时间存疑、同时刻顺序、重复账单、待处理引用，
 *             所有更正都带预览且可撤销。
 * free     —— 空白自由练习。
 */

let seq = 0
function rec(
  id: string,
  cardId: string,
  time: string,
  lineId: string,
  stopId: string,
  kind: 'board' | 'alight' | 'swipe',
  phase: 'in' | 'out',
  source: 'vehicle' | 'card' | 'manual',
  note?: string
) {
  seq += 1
  return { id, cardId, time, lineId, stopId, kind, phase, source, note, seq }
}

function bill(
  id: string,
  cardId: string,
  txnNo: string,
  time: string,
  lineId: string,
  amount: number,
  refRecordId?: string,
  memo?: string
) {
  return { id, cardId, txnNo, time, lineId, amount, refRecordId, memo }
}

const CARD_A = 'QL-A01（青岚学生卡）'
const CARD_B = 'QL-CAP（青岚市民卡）'
const CARD_D = 'QL-6620（青岚通勤卡）'

export const SCENARIO_BOUNDARY: Scenario = {
  id: 'boundary',
  name: '换乘卡点 · 60 分钟整',
  tagline: '为什么又上了一辆车，只扣了 ¥1？',
  description:
    '同一卡 2026-11-18 的五程记录：101 分区线 → 303 普通线（夹在中间）→ 202 固定线 → 101 同区程（距上次实际下车恰好 60 分 00 秒）→ 101 同区程（晚 1 秒）。逐笔点开收费可反查区段与条款判定。',
  cardId: CARD_A,
  highlights: ['中间夹一程 303 普通线仍可换乘', 'Δt = 60分00秒 按 ≤ 生效', 'Δt = 60分01秒 优惠不生效'],
  records: [
    rec('R-A01', CARD_A, '2026-11-18T09:00:00', 'L101', 'L101-S3', 'board', 'in', 'vehicle', '上车记录 · 中心广场（1区）'),
    rec('R-A02', CARD_A, '2026-11-18T09:18:00', 'L101', 'L101-S5', 'alight', 'out', 'vehicle', '下车记录 · 大学城（2区）'),
    rec('R-A03', CARD_A, '2026-11-18T09:25:00', 'L303', 'L303-S1', 'board', 'in', 'vehicle', '上车记录 · 中心广场（普通线）'),
    rec('R-A04', CARD_A, '2026-11-18T09:33:00', 'L303', 'L303-S3', 'alight', 'out', 'vehicle', '下车记录 · 柳岸小区'),
    rec('R-A05', CARD_A, '2026-11-18T09:40:00', 'L202', 'L202-S1', 'swipe', 'in', 'card', '上车刷卡 · 火车站'),
    rec('R-A06', CARD_A, '2026-11-18T09:55:00', 'L202', 'L202-S2', 'swipe', 'out', 'card', '下车刷卡 · 会展中心'),
    rec('R-A07', CARD_A, '2026-11-18T10:55:00', 'L101', 'L101-S2', 'board', 'in', 'vehicle', '上车记录 · 旧码头（1区）；距 R-A06 实际下车恰好 60 分钟'),
    rec('R-A08', CARD_A, '2026-11-18T11:10:00', 'L101', 'L101-S3', 'alight', 'out', 'vehicle', '下车记录 · 中心广场（1区）'),
    rec('R-A09', CARD_A, '2026-11-18T12:10:01', 'L101', 'L101-S4', 'board', 'in', 'vehicle', '上车记录 · 市立医院（2区）；比整点晚 1 秒'),
    rec('R-A10', CARD_A, '2026-11-18T12:26:00', 'L101', 'L101-S5', 'alight', 'out', 'vehicle', '下车记录 · 大学城（2区）')
  ],
  bills: [
    bill('B-A01', CARD_A, 'CZ1118-101', '2026-11-18T09:18:20', 'L101', 3, 'R-A02', '101 跨1区'),
    bill('B-A02', CARD_A, 'CZ1118-303', '2026-11-18T09:33:15', 'L303', 1, 'R-A04', '303 一票制'),
    bill('B-A03', CARD_A, 'CZ1118-202', '2026-11-18T09:55:20', 'L202', 5, 'R-A06', '202 固定票 6 元，换乘减 1'),
    bill('B-A04', CARD_A, 'CZ1118-102', '2026-11-18T11:10:20', 'L101', 1, 'R-A08', '101 同区 2 元，整点换乘减 1'),
    bill('B-A05', CARD_A, 'CZ1118-103', '2026-11-18T12:26:20', 'L101', 2, 'R-A10', '101 同区 2 元；晚 1 秒无换乘')
  ],
  guide: [
    {
      id: 'a1',
      title: '先看 09:40 的 202 路：中间夹了一程 303',
      detail:
        '这笔 ¥5 = 固定票 ¥6 − 换乘 ¥1。计时锚点是 R-A02（101路）09:18 的实际下车；R-A03→R-A04 是一程不参与优惠的 303 路，规则允许两优惠程之间至多插 1 程普通线，所以优惠链不断。',
      action: { type: 'locate-ride', rideStartRecordId: 'R-A05' }
    },
    {
      id: 'a2',
      title: '卡点①：10:55:00 上车，恰好 60 分 00 秒',
      detail:
        'R-A07 上车 10:55:00 − 锚点 R-A06 实际下车 09:55:00 = 60分00秒。条款写作 Δt ≤ 60分00秒（含整点），判定行显示「满足」，¥2 同区票减 ¥1，这笔只收 ¥1 —— 这就是「又上了一辆车却只加很少钱」的原因。',
      action: { type: 'locate-ride', rideStartRecordId: 'R-A07' }
    },
    {
      id: 'a3',
      title: '卡点②：12:10:01 上车，晚了 1 秒',
      detail:
        'R-A09 距 R-A08 实际下车 11:10:00 为 60分01秒，判定行显示 3601 > 3600，换乘优惠不生效；同区票 ¥2 全额收取。对比上一笔的条款判定即可看到边界按哪个条件处理。',
      action: { type: 'locate-ride', rideStartRecordId: 'R-A09' }
    },
    {
      id: 'a4',
      title: '导出逐笔对账',
      detail: '右上角「导出对账 CSV」会包含每笔金额拆分（基础票价/换乘减免/封顶调减）和每条条款的判定明细，可直接发给活动参与者核对。',
      action: { type: 'scroll-reconcile' }
    }
  ]
}

export const SCENARIO_CAP: Scenario = {
  id: 'cap',
  name: '日封顶 · 跨午夜',
  tagline: '最后一趟只收差额；过了 0 点重新计封顶',
  description:
    '同一卡 2026-11-19 至 11-20 的行程：白天三程累计 ¥9；23:47 上 101 路、00:12 下车（跨午夜），本程按上车日归账，优惠后 ¥5 但当日距 ¥12 封顶只剩 ¥3，所以只收差额 ¥3（封顶调减 −¥2）；次日 00:31 再上 202 路，属于新归账日，封顶重新累计，且换乘仍按真实时间连续计算。',
  cardId: CARD_B,
  highlights: ['封顶 ¥10，触顶程只收差额', '跨午夜同一车按上车日归账', '次日新行程封顶重置'],
  records: [
    rec('R-CP01', CARD_B, '2026-11-19T07:52:00', 'L101', 'L101-S3', 'board', 'in', 'vehicle', '上车 · 中心广场（1区）'),
    rec('R-CP02', CARD_B, '2026-11-19T08:15:00', 'L101', 'L101-S5', 'alight', 'out', 'vehicle', '下车 · 大学城（2区），跨1区'),
    rec('R-CP03', CARD_B, '2026-11-19T08:25:00', 'L202', 'L202-S1', 'swipe', 'in', 'card', '上车刷卡 · 火车站（距上程下车 10 分钟）'),
    rec('R-CP04', CARD_B, '2026-11-19T08:50:00', 'L202', 'L202-S2', 'swipe', 'out', 'card', '下车刷卡 · 会展中心'),
    rec('R-CP05', CARD_B, '2026-11-19T12:30:00', 'L303', 'L303-S1', 'board', 'in', 'vehicle', '午间普通线 · 中心广场'),
    rec('R-CP06', CARD_B, '2026-11-19T12:40:00', 'L303', 'L303-S3', 'alight', 'out', 'vehicle', '下车 · 柳岸小区'),
    rec('R-CP07', CARD_B, '2026-11-19T23:47:00', 'L101', 'L101-S7', 'board', 'in', 'vehicle', '深夜上车 · 西山口（3区）'),
    rec('R-CP08', CARD_B, '2026-11-20T00:12:00', 'L101', 'L101-S3', 'alight', 'out', 'vehicle', '次日凌晨下车 · 中心广场（1区）；同一趟车跨过午夜'),
    rec('R-CP09', CARD_B, '2026-11-20T00:31:00', 'L202', 'L202-S2', 'board', 'in', 'vehicle', '换日后第一趟 · 会展中心；距 R-CP08 实际下车 19 分钟'),
    rec('R-CP10', CARD_B, '2026-11-20T00:47:00', 'L202', 'L202-S3', 'alight', 'out', 'vehicle', '下车 · 空港T2')
  ],
  bills: [
    bill('B-CP01', CARD_B, 'CZ1119-01', '2026-11-19T08:15:20', 'L101', 3, 'R-CP02', '101 跨1区'),
    bill('B-CP02', CARD_B, 'CZ1119-02', '2026-11-19T08:50:20', 'L202', 5, 'R-CP04', '202 票 6 元，换乘减 1'),
    bill('B-CP03', CARD_B, 'CZ1119-03', '2026-11-19T12:40:15', 'L303', 1, 'R-CP06', '303 一票制'),
    bill('B-CP04', CARD_B, 'CZ1120-04', '2026-11-20T00:12:20', 'L101', 3, 'R-CP08', '101 跨2区 5 元；当日封顶只收差额 3 元'),
    bill('B-CP05', CARD_B, 'CZ1120-05', '2026-11-20T00:47:20', 'L202', 5, 'R-CP10', '202 新归账日；换乘减 1')
  ],
  guide: [
    {
      id: 'c1',
      title: '白天三程：累计 ¥9',
      detail: 'R-CP01 收 ¥3（跨1区）；R-CP03 的 202 路距 R-CP02 实际下车仅 10 分钟，换乘减 ¥1 收 ¥5；午间 303 普通线 ¥1。2026-11-19 归账日累计 3+5+1=¥9。',
      action: { type: 'locate-ride', rideStartRecordId: 'R-CP01' }
    },
    {
      id: 'c2',
      title: '深夜跨午夜程：封顶只收差额 ¥3',
      detail:
        'R-CP07（23:47 西山口3区）→ R-CP08（00:12 中心广场1区）跨 2 区，基础票 ¥5；距上一优惠程 R-CP04 实际下车已约 15 小时，T-60 时限不满足（中间虽有 1 程 303 符合链条件，但时间条件失败）。归账日仍为上车日 2026-11-19：当日此前已计 3+5+1=¥9，封顶 ¥12，剩余额度 ¥3；本程优惠后 ¥5 被封顶为「只收差额 ¥3」，封顶调减 −¥2。点开该程的 C-DAY 条款可看到完整算式。',
      action: { type: 'locate-ride', rideStartRecordId: 'R-CP07' }
    },
    {
      id: 'c3',
      title: '次日 00:31：新归账日，封顶重置',
      detail: 'R-CP09/R-CP10 上车时间在 2026-11-20，计入新的封顶日（额度重新 ¥10）；它距 R-CP08 的实际下车 00:12 只有 19 分钟，换乘优惠按真实时间连续计算仍生效，¥6−¥1=¥5。',
      action: { type: 'locate-ride', rideStartRecordId: 'R-CP09' }
    }
  ]
}

export const SCENARIO_DISPUTE: Scenario = {
  id: 'dispute',
  name: '模拟争议行程 · 逐项核对',
  tagline: '一条缺下车、一条时间存疑、一对同时刻、两笔重复账单',
  description:
    '活动预留的争议核对包（卡 QL-6620，2026-11-25）：R-D01 只有上车没有下车（待处理，账单 B-D09 也挂起）；R-D05 下车刷卡时间被申诉；R-D11 与 R-D12 同为 11:42:00 需人工定先后；账单中 B-D07/B-D08 重复引用同一条 R-D04。所有更正先预览连带改动，应用后可撤销并恢复原明细。',
  cardId: CARD_D,
  highlights: ['缺下车记录保留待处理', '更正刷卡时间预览连环影响', '同时刻记录手动排序', '同一原记录重复扣费识别', '更正可撤销恢复原明细'],
  records: [
    rec('R-D01', CARD_D, '2026-11-25T07:40:12', 'L101', 'L101-S3', 'board', 'in', 'vehicle', '车载上报上车 · 中心广场（1区）；此后缺少同线路下车记录'),
    rec('R-D02', CARD_D, '2026-11-25T08:05:03', 'L101', 'L101-S4', 'board', 'in', 'vehicle', '上车 · 市立医院（2区）'),
    rec('R-D03', CARD_D, '2026-11-25T08:22:40', 'L101', 'L101-S5', 'alight', 'out', 'vehicle', '下车 · 大学城（2区）'),
    rec('R-D04', CARD_D, '2026-11-25T09:02:15', 'L202', 'L202-S1', 'swipe', 'in', 'card', '上车刷卡 · 火车站（被两笔账单重复引用）'),
    rec('R-D05', CARD_D, '2026-11-25T09:24:08', 'L202', 'L202-S2', 'swipe', 'out', 'card', '下车刷卡 · 会展中心；乘客申诉实际时间约 09:25:10'),
    rec('R-D06', CARD_D, '2026-11-25T09:30:00', 'L303', 'L303-S1', 'board', 'in', 'vehicle', '上车 · 中心广场（303普通线）'),
    rec('R-D07', CARD_D, '2026-11-25T09:37:22', 'L303', 'L303-S3', 'alight', 'out', 'vehicle', '下车 · 柳岸小区'),
    rec('R-D08', CARD_D, '2026-11-25T10:25:00', 'L101', 'L101-S5', 'board', 'in', 'vehicle', '上车 · 大学城（2区）'),
    rec('R-D09', CARD_D, '2026-11-25T10:41:50', 'L101', 'L101-S3', 'alight', 'out', 'vehicle', '下车 · 中心广场（1区）'),
    rec('R-D10', CARD_D, '2026-11-25T11:30:00', 'L303', 'L303-S4', 'board', 'in', 'vehicle', '上车 · 公园南门（303）'),
    rec('R-D11', CARD_D, '2026-11-25T11:42:00', 'L303', 'L303-S1', 'alight', 'out', 'vehicle', '下车 · 中心广场；与 R-D12 时间戳完全相同'),
    rec('R-D12', CARD_D, '2026-11-25T11:42:00', 'L101', 'L101-S3', 'board', 'in', 'vehicle', '上车 · 中心广场（101）；与 R-D11 时间戳完全相同，先后需人工确认'),
    rec('R-D13', CARD_D, '2026-11-25T12:05:00', 'L101', 'L101-S6', 'alight', 'out', 'vehicle', '下车 · 科技园（3区）')
  ],
  bills: [
    bill('B-D01', CARD_D, 'CZ251125-001', '2026-11-25T08:23:05', 'L101', 2, 'R-D03', '101 市立医院→大学城 同区 ¥2'),
    bill('B-D02', CARD_D, 'CZ251125-002', '2026-11-25T09:24:15', 'L202', 6, 'R-D05', '202 全额 ¥6，未计换乘优惠'),
    bill('B-D03', CARD_D, 'CZ251125-003', '2026-11-25T09:37:30', 'L303', 1, 'R-D07', '303 一票制'),
    bill('B-D04', CARD_D, 'CZ251125-004', '2026-11-25T10:42:05', 'L101', 3, 'R-D09', '101 大学城→中心广场 跨1区'),
    bill('B-D05', CARD_D, 'CZ251125-005', '2026-11-25T11:42:10', 'L303', 1, 'R-D11', '303 公园南门→中心广场'),
    bill('B-D06', CARD_D, 'CZ251125-006', '2026-11-25T12:05:20', 'L101', 5, 'R-D13', '101 中心广场→科技园 跨2区'),
    bill('B-D07', CARD_D, 'CZ251125-007', '2026-11-25T09:02:30', 'L202', 6, 'R-D04', '202 上车刷卡扣款流水 A'),
    bill('B-D08', CARD_D, 'CZ251125-008', '2026-11-25T09:02:31', 'L202', 6, 'R-D04', '202 同一上车刷卡的重复扣款流水 B'),
    bill('B-D09', CARD_D, 'CZ251125-009', '2026-11-25T07:58:10', 'L101', 3, 'R-D01', '101 中心广场上车区段扣款；下车记录缺失，暂无法配对')
  ],
  guide: [
    {
      id: 'd1',
      title: '① 补录 R-D01 漏掉的下车',
      detail:
        'R-D01（07:40 中心广场上 101）没有下车记录，它和账单 B-D09（¥3）都挂在待处理。点「补录下车」，建议补 07:57 大学城下车。右侧预览会显示：新增一程 ¥3、R-D02 那程因获得换乘锚点从 ¥2 变 ¥1，并连带改变当天封顶分配；应用后可随时撤销。',
      action: { type: 'add-alight', recordId: 'R-D01', suggestedTime: '2026-11-25T07:57:00', suggestedStopId: 'L101-S5' },
      doneCheck: 'record-resolved',
      checkTargetId: 'R-D01'
    },
    {
      id: 'd2',
      title: '② 更正 R-D05 刷卡时间到 09:25:10',
      detail:
        '原时间 09:24:08 使 R-D08（10:25 上车）距锚点实际下车为 60分52秒，换乘不生效；更正为 09:25:10 后间隔 59分50秒，T-60 生效：R-D08 由 ¥3 变 ¥2，并通过封顶连锁使 R-D12 那程从 ¥0 变 ¥1。预览里可逐笔看到。',
      action: {
        type: 'edit-record',
        recordId: 'R-D05',
        patch: { time: '2026-11-25T09:25:10' },
        hint: '更正为乘客申诉的 09:25:10'
      },
      doneCheck: 'record-time',
      checkTargetId: 'R-D05',
      checkValue: '2026-11-25T09:25:10'
    },
    {
      id: 'd3',
      title: '③ 决定 11:42:00 两条同时刻记录的先后',
      detail:
        'R-D11（303 下车）与 R-D12（101 上车）时间戳相同。默认按录入顺序把 R-D11 排在前，配对为 R-D10→R-D11 与 R-D12→R-D13 两程；用时间线上的「提前/推后」颠倒顺序，会看到两程解体为待处理——这正是手动定序的意义。试完点「撤销上一步」恢复。',
      action: { type: 'scroll-records' },
      doneCheck: 'tie-touched'
    },
    {
      id: 'd4',
      title: '④ 到对账面板逐项核对账单',
      detail:
        '重点看：X2（R-D04→R-D05）被 B-D02/B-D07/B-D08 三笔账单引用，其中 B-D07/B-D08 重复引用 R-D04，应标记重复扣费且同一原记录只认一次；B-D09 随 R-D01 补录后会从待匹配变为一致。已确认应收始终有独立小计，不受待处理记录影响。',
      action: { type: 'scroll-reconcile' }
    }
  ]
}

export const SCENARIO_FREE: Scenario = {
  id: 'free',
  name: '自由练习',
  tagline: '自己录入一串记录，观察计费',
  description: '空白场景：用「新增记录」按时间顺序录入上车/下车/刷卡记录（同一卡），引擎会实时配对、计价并给出条款判定。也可以在任意场景上直接增改，所有改动都能撤销。',
  cardId: 'QL-FREE（自定义卡）',
  highlights: ['手动添加记录', '实时重算与条款追踪'],
  records: [],
  bills: [],
  guide: [
    {
      id: 'f1',
      title: '录入第一程',
      detail: '点左上方「＋ 新增记录」，选择线路、站点、时间与类型（上车/下车/刷卡）。建议先录一条 101 上车，再录同线路下车。',
      action: { type: 'scroll-records' }
    },
    {
      id: 'f2',
      title: '制造换乘卡点',
      detail: '再录一条 202 上车，把时间设在第一程实际下车后 60 分钟整附近，观察 T-60 判定行的秒数比较。',
      action: { type: 'scroll-records' }
    }
  ]
}

export const SCENARIOS: Scenario[] = [SCENARIO_BOUNDARY, SCENARIO_CAP, SCENARIO_DISPUTE, SCENARIO_FREE]

export function getScenario(id: string): Scenario {
  return SCENARIOS.find((s) => s.id === id) ?? SCENARIO_BOUNDARY
}

/** 供测试复用：把某场景的记录按引擎需要的 seq 规范化（seed 已带 seq） */
export function cloneScenario(s: Scenario): Scenario {
  return {
    ...s,
    records: s.records.map((r) => ({ ...r })),
    bills: s.bills.map((b) => ({ ...b })),
    guide: s.guide.map((g) => ({ ...g, action: g.action ? ({ ...g.action } as Scenario['guide'][number]['action']) : undefined }))
  }
}
