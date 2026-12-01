/**
 * 模拟比赛数据（全部本地构造，不连硬件）。
 * 两场练习赛：
 *  R1 演习场 A：多条接收乱序信号 + 1道迟到折返包 + 2道假触板双抖 +
 *     3道两个信号都可能算折返（选择会级联影响终点对位）+ 4/5道串道改派
 *  R2 演习场 B：1道缺最后触板（人工补登），其余泳道正常
 *
 * 原始信号的 id（原始号）与 seq（接收顺序）一经生成不再改变；
 * 复核中的改派/采用/弃用/补登全部保存在 ReviewData 中。
 */
import type { RaceDef, RawSignal } from '../types'

export const MEET = {
  title: '游泳社校内赛 · 计时信号复核台',
  subtitle: '2026 秋季校内演习 / 本地模拟数据 / 不连接计时硬件',
  operator: '计时员·小林',
}

const CHECKPOINTS_100 = [
  { id: 'start', label: '出发', short: '发', kind: 'start' as const, order: 0, distanceM: 0 },
  { id: 'turn-1', label: '折返', short: '折', kind: 'turn' as const, order: 1, distanceM: 50 },
  { id: 'finish', label: '终点', short: '终', kind: 'finish' as const, order: 2, distanceM: 100 },
]

export const RACES: RaceDef[] = [
  {
    id: 'R1',
    name: '演习场 A',
    scenarioTitle: '多信号乱序 · 双抖 · 串道',
    scenarioBrief:
      '100 米（50m 池），5 条泳道。本场故意混入：迟到的折返包、假触板双信号、同一趟两个都可能成立的候选、以及一条报到 4 道但实际属于 5 道的串道信号。建议按右侧原始信号流逐条对账，再处理各泳道节点。',
    distanceM: 100,
    poolM: 50,
    laneCount: 5,
    checkpoints: CHECKPOINTS_100,
    dupWindowSec: 0.3,
    minSplitSec: 18,
    maxSplitSec: 45,
    paceSecPerLength: 28,
    scenario: 'out-of-order',
  },
  {
    id: 'R2',
    name: '演习场 B',
    scenarioTitle: '缺最后触板 · 人工补登',
    scenarioBrief:
      '100 米（50m 池），4 条泳道。1 道终点触板信号漏采，只有出发与折返；计时员现场留有手记时间 58.760。可在「终点」节点发起补登（需填原因与来源）；也可故意填入早于出发或与折返倒置的时间，验证无法采用的拦截。',
    distanceM: 100,
    poolM: 50,
    laneCount: 4,
    checkpoints: CHECKPOINTS_100,
    dupWindowSec: 0.3,
    minSplitSec: 18,
    maxSplitSec: 45,
    paceSecPerLength: 28.5,
    scenario: 'missing-finish',
    suggestedSupplement: {
      lane: 1,
      checkpointId: 'finish',
      t: 58.76,
      reason: '终点触板主机未采集到信号；计时员现场手记 58.760，与裁判目视一致，待视频回放归档',
      source: '计时员手记',
    },
  },
]

function sig(
  id: string,
  seq: number,
  raceId: string,
  rawLane: number,
  t: number,
  device: string,
  wall: string,
  extra: Partial<RawSignal> = {},
): RawSignal {
  return { id, seq, raceId, rawLane, t, device, wall, ...extra }
}

export const RAW_SIGNALS: RawSignal[] = [
  // ================= R1 演习场 A（seq = 主机接收顺序，刻意乱序） =================
  sig('RAW-A-001', 1, 'R1', 3, 0.0, '出发信号器', '出发台'),
  sig('RAW-A-002', 2, 'R1', 1, 0.0, '出发信号器', '出发台'),
  sig('RAW-A-003', 3, 'R1', 5, 0.0, '出发信号器', '出发台'),
  sig('RAW-A-004', 4, 'R1', 2, 0.0, '出发信号器', '出发台'),
  sig('RAW-A-005', 5, 'R1', 4, 0.0, '出发信号器', '出发台'),
  // 第一段触板：接收顺序与比赛时间/泳道交叉
  sig('RAW-A-006', 6, 'R1', 3, 27.2, '3道折返触板', '50m 折返壁'),
  sig('RAW-A-007', 7, 'R1', 4, 27.6, '4道折返触板（通道异常）', '50m 折返壁', {
    note: '主机备注：该脉冲同时在 5 道通道有镜像波形，疑似串道',
  }),
  sig('RAW-A-008', 8, 'R1', 2, 27.84, '2道折返触板', '50m 折返壁'),
  sig('RAW-A-009', 9, 'R1', 2, 27.96, '2道折返触板（抖动复脉冲）', '50m 折返壁', {
    note: '同一触板 120ms 内第二次触发，疑似假触板抖动',
  }),
  sig('RAW-A-010', 10, 'R1', 3, 29.6, '3道折返触板（二次触发）', '50m 折返壁', {
    note: '转身触板后约 2.4s 又出现一次脉冲；两条都可能算作折返，改选较晚这条会让终点对位顺延',
  }),
  sig('RAW-A-011', 11, 'R1', 4, 28.9, '4道折返触板', '50m 折返壁'),
  // 终点段
  sig('RAW-A-012', 12, 'R1', 3, 55.2, '3道终点触板', '100m 终点壁'),
  sig('RAW-A-013', 13, 'R1', 5, 55.6, '5道终点触板', '100m 终点壁'),
  sig('RAW-A-014', 14, 'R1', 2, 56.88, '2道终点触板', '100m 终点壁'),
  sig('RAW-A-015', 15, 'R1', 1, 57.12, '1道终点触板', '100m 终点壁'),
  sig('RAW-A-016', 16, 'R1', 3, 57.6, '3道终点触板（第二脉冲）', '100m 终点壁', {
    note: '与 RAW-A-012 相隔 2.4s；当折返采用较晚的 RAW-A-010 时，本信号会顺延对位为终点',
  }),
  sig('RAW-A-017', 17, 'R1', 4, 57.8, '4道终点触板', '100m 终点壁'),
  // 迟到包：1道折返信号的数据包最后才到（比赛时间其实很早）
  sig('RAW-A-018', 18, 'R1', 1, 28.36, '1道折返触板（延迟上报）', '50m 折返壁', {
    latePacket: true,
    note: '网络重传导致该折返包在全部终点信号之后才收到',
  }),

  // ================= R2 演习场 B（1道缺终点） =================
  sig('RAW-B-001', 1, 'R2', 3, 0.0, '出发信号器', '出发台'),
  sig('RAW-B-002', 2, 'R2', 1, 0.0, '出发信号器', '出发台'),
  sig('RAW-B-003', 3, 'R2', 2, 0.0, '出发信号器', '出发台'),
  sig('RAW-B-004', 4, 'R2', 4, 0.0, '出发信号器', '出发台'),
  sig('RAW-B-005', 5, 'R2', 3, 27.65, '3道折返触板', '50m 折返壁'),
  sig('RAW-B-006', 6, 'R2', 2, 28.02, '2道折返触板', '50m 折返壁'),
  sig('RAW-B-007', 7, 'R2', 1, 29.14, '1道折返触板', '50m 折返壁'),
  sig('RAW-B-008', 8, 'R2', 4, 28.4, '4道折返触板', '50m 折返壁'),
  sig('RAW-B-009', 9, 'R2', 3, 55.4, '3道终点触板', '100m 终点壁'),
  sig('RAW-B-010', 10, 'R2', 2, 56.31, '2道终点触板', '100m 终点壁'),
  sig('RAW-B-011', 11, 'R2', 4, 57.05, '4道终点触板', '100m 终点壁'),
  // 注意：R2 1 道没有任何终点原始信号 —— 等待人工补登
]

/** 初始状态下已经被值班计时员确认过完赛的泳道（用于演示结果变更后回到待复核） */
export const PRE_CONFIRMED: Record<string, number[]> = {
  // R1 的 4 道按主机原始泳道已确认过（其中 RAW-A-007 实为 5 道串道信号，待改派）
  R1: [1, 4],
  R2: [2, 3],
}

export function raceById(id: string): RaceDef {
  const race = RACES.find((r) => r.id === id)
  if (!race) throw new Error(`unknown race ${id}`)
  return race
}

export function rawSignalsOf(raceId: string): RawSignal[] {
  return RAW_SIGNALS.filter((s) => s.raceId === raceId)
}
