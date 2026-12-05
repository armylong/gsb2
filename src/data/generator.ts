import type {
  CorrectionSpec,
  Cue,
  EventStatus,
  Fact,
  ProcessEvent,
  ProcessKey,
  Scenario,
} from '../types'
import { PROCESSES, PROCESS_MAP } from './processes'

/** 虚构课程日：2026-09-19 08:00（本地时间） */
export const DAY_BASE = new Date(2026, 8, 19, 8, 0, 0).getTime()
const MIN = 60_000

type Rng = () => number

/** 确定性随机：同一种子每次重放得到完全一致的事件流 */
function mulberry32(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const ri = (rng: Rng, min: number, max: number) => min + Math.floor(rng() * (max - min + 1))
function pick<T>(rng: Rng, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]
}

const OPERATORS = [
  '林晚', '沈砚', '周禾', '顾之', '苏晴', '陈墨', '阿柚', '何舟',
  '方竹', '唐小满', '白鹭', '江离',
] as const

const STATIONS = [
  '东廊一号碑', '东廊二号碑', '西厢房·甲台', '西厢房·乙台',
  '中庭大碑', '拓坊后堂·三号案', '碑廊·第七通', '书院侧院·石屏',
] as const

const BATCH_WORDS = [
  '晨钟', '松烟', '石纹', '秋桂', '墨池', '传拓', '云纹', '古碑',
  '朱砂', '素纸', '山岚', '竹影', '砚田', '碑阴', '拓声', '霜毫',
  '苔痕', '石鼓', '兰亭', '霜秋',
] as const

const LATE_WORDS = ['辰时遗稿', '晨补残页', '离线缓存', '山后补传', '旧档回补', '断网续传'] as const

function rollStatus(rng: Rng): EventStatus {
  const r = rng()
  if (r < 0.7) return 'ok'
  if (r < 0.9) return 'warn'
  return 'error'
}

/** 按事实键生成 plausible 的现场取值 */
function factValue(key: string, rng: Rng, status: EventStatus): string {
  switch (key) {
    case 'moisture':
      return `${ri(rng, 48, 72)}%`
    case 'clarity':
      return pick(rng, ['甲级', '甲级', '乙级', '优良'])
    case 'cracks':
      return `${ri(rng, 0, 2)} 处`
    case 'sheets':
      return `${ri(rng, 1, 3)} 张`
    case 'humidity':
      return `${ri(rng, 62, 78)}%`
    case 'align':
      return `${(rng() * 2.4 + 0.2).toFixed(1)} mm`
    case 'strokes':
      return `${ri(rng, 6, 12)} 遍`
    case 'bubbles':
      return status === 'error' ? `${ri(rng, 2, 5)} 个` : `${ri(rng, 0, 1)} 个`
    case 'tear':
      return pick(rng, ['低', '低', '中'])
    case 'beats':
      return `${ri(rng, 96, 158)} 遍`
    case 'force':
      return `${(rng() * 1.2 + 2.2).toFixed(1)} kg`
    case 'depth':
      return `${(rng() * 0.8 + 1.4).toFixed(1)} mm`
    case 'density':
      return `${ri(rng, 38, 58)}%`
    case 'pats':
      return `${ri(rng, 180, 420)} 次`
    case 'layers':
      return `${ri(rng, 3, 6)} 层`
    case 'coverage':
      return `${ri(rng, 92, 100)}%`
    case 'evenness':
      return `${ri(rng, 82, 98)} 分`
    case 'defects':
      return status === 'ok' ? `${ri(rng, 0, 1)} 处` : `${ri(rng, 2, 6)} 处`
    case 'integrity':
      return `${ri(rng, 94, 100)}%`
    case 'liftTime':
      return `${ri(rng, 28, 75)} 秒`
    case 'tears':
      return `${status === 'error' ? ri(rng, 1, 2) : 0} 处`
    case 'items':
      return `${ri(rng, 10, 12)}/12`
    case 'score':
      return `${ri(rng, 82, 97)} 分`
    case 'archive':
      return `${ri(rng, 2, 3)}/3 项`
    default:
      return '—'
  }
}

interface MakeEventOpts {
  id: string
  batchName: string
  batchIndex: number
  process: ProcessKey
  occurredAt: number
  arrivedAt: number
  rng: Rng
  status?: EventStatus
  late?: boolean
  lateGapMin?: number
  overrides?: Record<string, string>
  titleOverride?: string
  summaryOverride?: string
}

function makeEvent(o: MakeEventOpts): ProcessEvent {
  const def = PROCESS_MAP[o.process]
  const status = o.status ?? rollStatus(o.rng)
  const facts: Fact[] = def.factLabels.map((f) => ({
    key: f.key,
    label: f.label,
    value: factValue(f.key, o.rng, status),
  }))
  if (o.overrides) {
    for (const f of facts) {
      if (o.overrides[f.key] !== undefined) f.value = o.overrides[f.key]
    }
  }
  return {
    id: o.id,
    batchName: o.batchName,
    batchIndex: o.batchIndex,
    process: o.process,
    occurredAt: o.occurredAt,
    arrivedAt: o.arrivedAt,
    arriveSeq: 0, // 由 store 入库时按送达顺序分配
    title: o.titleOverride ?? pick(o.rng, def.titles),
    summary: o.summaryOverride ?? pick(o.rng, def.summaries),
    detail: pick(o.rng, def.details),
    operator: pick(o.rng, OPERATORS),
    station: pick(o.rng, STATIONS),
    status,
    facts,
    late: o.late ?? false,
    lateGapMin: o.lateGapMin,
    revisions: [],
  }
}

/** 造一组迟到补报事件：发生在更早的时间，到达在当前窗口 */
function makeLateBurst(
  rng: Rng,
  idPrefix: string,
  count: number,
  burstIndex: number,
  arrivalMinBase: number,
): ProcessEvent[] {
  const batchName = `补录批次「${LATE_WORDS[burstIndex % LATE_WORDS.length]}」`
  const arrivedAt = DAY_BASE + (arrivalMinBase + rng() * 6) * MIN
  const out: ProcessEvent[] = []
  for (let k = 0; k < count; k++) {
    const occMin = ri(rng, 6, 86)
    const occurredAt = DAY_BASE + occMin * MIN
    const process = PROCESSES[ri(rng, 0, PROCESSES.length - 1)].key
    out.push(
      makeEvent({
        id: `${idPrefix}-${String(k + 1).padStart(2, '0')}`,
        batchName,
        batchIndex: 90 + burstIndex,
        process,
        occurredAt,
        arrivedAt: arrivedAt + k * 1000,
        rng,
        late: true,
        lateGapMin: Math.max(1, Math.round((arrivedAt - occurredAt) / MIN)),
        status: rng() < 0.18 ? 'warn' : 'ok',
      }),
    )
  }
  return out
}

/**
 * 样例一：常规批次快流。
 * 24 个正常批次（约 340 条）逐批到达，穿插 6 组迟到补录，
 * 并在 3 个位置安排更正（含数值更正与结论更正）。
 */
export function buildScenarioA(): Scenario {
  const rng = mulberry32(0x4a31_2026)
  const cues: Cue[] = []
  let eventCount = 0
  let lateCount = 0
  let correctionCount = 0

  const addDeliver = (events: ProcessEvent[], delay: number) => {
    cues.push({ kind: 'deliver', delay, events })
    eventCount += events.length
  }

  const BATCHES = 24
  for (let i = 0; i < BATCHES; i++) {
    const batchName = `批次 ${String(i + 1).padStart(2, '0')}「${BATCH_WORDS[i % BATCH_WORDS.length]}」`
    const count = ri(rng, 12, 16)
    const batchMin = 4 + i * 6.4
    const events: ProcessEvent[] = []

    for (let j = 0; j < count; j++) {
      const globalIdx = eventCount + j
      // 工序轮转，保证每个筛选维度在每个时间段都有内容
      let process: ProcessKey = PROCESSES[globalIdx % PROCESSES.length].key
      let overrides: Record<string, string> | undefined
      let status: EventStatus | undefined

      // 三个固定更正锚点
      if (i === 5 && j === 0) {
        process = 'ink'
        overrides = { density: '42%' }
        status = 'warn'
      } else if (i === 13 && j === 0) {
        process = 'beat'
        overrides = { beats: '120 遍' }
        status = 'warn'
      } else if (i === 20 && j === 0) {
        process = 'rub'
        status = 'ok'
      } else if (j === 0 && i % 3 === 1) {
        // 每三个批次放一条异常，保证“只看异常”始终有料
        status = i % 2 === 0 ? 'error' : 'warn'
      }

      const occMin = batchMin - 2.5 + rng() * 5
      const occurredAt = DAY_BASE + occMin * MIN
      const arrivedAt = occurredAt + ri(rng, 18, 150) * 1000

      events.push(
        makeEvent({
          id: `A-B${String(i + 1).padStart(2, '0')}-${String(j + 1).padStart(2, '0')}`,
          batchName,
          batchIndex: i + 1,
          process,
          occurredAt,
          arrivedAt,
          rng,
          status,
          overrides,
        }),
      )
    }

    addDeliver(events, i === 0 ? 700 : ri(rng, 850, 1650))

    // 每 4 批插入一组迟到补报
    if (i % 4 === 3) {
      const late = makeLateBurst(rng, `A-L${String(i / 4 + 1).padStart(2, '0')}`, ri(rng, 2, 4), i, 92 + i * 2.2)
      addDeliver(late, ri(rng, 650, 1150))
      lateCount += late.length
    }

    // 更正节拍
    if (i === 5) {
      cues.push({
        kind: 'correct',
        delay: 1500,
        spec: {
          targetId: 'A-B06-01',
          field: 'fact',
          factKey: 'density',
          after: '47%',
          reason: '课后对照拓片复测墨色浓度，原报 42% 为现场目测估算值',
          at: DAY_BASE + 48 * MIN,
        },
      })
      correctionCount++
    } else if (i === 13) {
      cues.push({
        kind: 'correct',
        delay: 1500,
        spec: {
          targetId: 'A-B14-01',
          field: 'fact',
          factKey: 'beats',
          after: '144 遍',
          reason: '助教核对打刷计数与视频记录，补记遗漏的 24 遍',
          at: DAY_BASE + 96 * MIN,
        },
      })
      correctionCount++
    } else if (i === 20) {
      cues.push({
        kind: 'correct',
        delay: 1600,
        spec: {
          targetId: 'A-B21-01',
          field: 'summary',
          after:
            '整体墨色均匀，浓淡过渡自然；二十八字完整清晰，无漏拓、无重影。经复核，“年”字末端轻微墨晕系该纸偏湿所致，已记入复盘，不影响验收。',
          reason: '任课教师复核后补充墨晕成因与验收结论',
          at: DAY_BASE + 138 * MIN,
        },
      })
      correctionCount++
    }
  }

  return {
    id: 'steady',
    name: '样例一 · 日常批次快流',
    shortName: '日常快流',
    tagline: '约 340 条事件、24 批逐批送达，含迟到归位与三处更正',
    description:
      '课堂常规回报流：事件按批次快速到达，少量回报因网络延迟迟到，系统按发生时刻插回时间线并加盖「补到」；播放过程中会有三条旧记录被更正，变更前后内容留存在原卡片内。可随时暂停、调速或重新回放。',
    cues,
    eventCount,
    lateCount,
    correctionCount,
  }
}

/**
 * 样例二：翻到中段触发连续补旧 + 更正已展开条目。
 * 前段约 130 条快速送达并停在 gate；用户翻到列表中段（或点演示按钮）后，
 * 连续 5 组旧条目补插到中段各处，随后更正一条已展开的墨色记录。
 */
export function buildScenarioB(): Scenario {
  const rng = mulberry32(0xb2b2_2026)
  const cues: Cue[] = []
  let eventCount = 0
  let lateCount = 0
  let correctionCount = 0

  const addDeliver = (events: ProcessEvent[], delay: number) => {
    cues.push({ kind: 'deliver', delay, events })
    eventCount += events.length
  }

  // —— 第一阶段：10 个正常批次，节奏较快 ——
  const PHASE1 = 10
  for (let i = 0; i < PHASE1; i++) {
    const batchName = `批次 ${String(i + 1).padStart(2, '0')}「${BATCH_WORDS[i % BATCH_WORDS.length]}」`
    const count = ri(rng, 12, 15)
    const batchMin = 4 + i * 5.6
    const events: ProcessEvent[] = []

    for (let j = 0; j < count; j++) {
      const globalIdx = eventCount + j
      let process: ProcessKey = PROCESSES[globalIdx % PROCESSES.length].key
      let overrides: Record<string, string> | undefined
      let titleOverride: string | undefined

      // 核心更正锚点：发生时刻 08:38，恰在时间线中段
      if (i === 4 && j === 0) {
        process = 'ink'
        overrides = { density: '41%', pats: '260 次', layers: '3 层' }
        titleOverride = '第三层扑墨完成，墨色初成'
      } else if (j === 0 && i === 7) {
        // 一条中段异常，方便演示异常筛选
        // （状态在下方传入）
      }

      const occMin = i === 4 && j === 0 ? 38 : batchMin - 2 + rng() * 4.5
      const occurredAt = DAY_BASE + occMin * MIN
      const arrivedAt = occurredAt + ri(rng, 15, 120) * 1000
      const status: EventStatus | undefined = i === 7 && j === 0 ? 'error' : undefined

      events.push(
        makeEvent({
          id: i === 4 && j === 0 ? 'B-CORE-01' : `B-B${String(i + 1).padStart(2, '0')}-${String(j + 1).padStart(2, '0')}`,
          batchName: i === 4 && j === 0 ? '批次 05「墨池」' : batchName,
          batchIndex: i + 1,
          process,
          occurredAt,
          arrivedAt,
          rng,
          status,
          overrides,
          titleOverride,
        }),
      )
    }
    addDeliver(events, i === 0 ? 600 : ri(rng, 420, 820))
  }

  // —— 闸门：等待用户翻到中段 ——
  cues.push({
    kind: 'gate',
    delay: 900,
    gate: 'mid-scroll',
    hint: '前段已送达。向上翻到列表中段，将触发连续补录',
  })

  // —— 第二阶段：连续 5 组补旧（每组 4–5 条） ——
  const BURSTS = 5
  for (let b = 0; b < BURSTS; b++) {
    const n = b === 2 ? 5 : 4
    const late = makeLateBurst(rng, `B-L${String(b + 1).padStart(2, '0')}`, n, b, 96 + b * 2.5)
    // 让补录条目发生时刻集中在 08:10–08:52，围绕核心锚点（08:38）上下插位
    late.forEach((ev, k) => {
      const occMin = 10 + b * 8 + k * 2.2 + rng() * 3
      ev.occurredAt = DAY_BASE + occMin * MIN
      ev.lateGapMin = Math.max(1, Math.round((ev.arrivedAt - ev.occurredAt) / MIN))
    })
    addDeliver(late, ri(rng, 620, 1000))
    lateCount += late.length
  }

  // —— 更正：优先更正用户当前已展开的条目，否则更正核心锚点（会自动展开） ——
  cues.push({
    kind: 'correct',
    delay: 1300,
    spec: {
      targetId: 'B-CORE-01',
      field: 'fact',
      factKey: 'density',
      after: '46%',
      reason: '对照已揭拓片复测墨色浓度，更正现场目测的 41%',
      at: DAY_BASE + 110 * MIN,
      autoExpand: true,
    },
  })
  correctionCount++

  // —— 第三阶段：收尾批次 ——
  for (let i = 0; i < 3; i++) {
    const batchName = `批次 ${String(PHASE1 + i + 1).padStart(2, '0')}「${BATCH_WORDS[(PHASE1 + i) % BATCH_WORDS.length]}」`
    const count = ri(rng, 10, 13)
    const batchMin = 62 + i * 8
    const events: ProcessEvent[] = []
    for (let j = 0; j < count; j++) {
      const globalIdx = eventCount + j
      const process = PROCESSES[globalIdx % PROCESSES.length].key
      const occurredAt = DAY_BASE + (batchMin - 2 + rng() * 5) * MIN
      const arrivedAt = occurredAt + ri(rng, 20, 140) * 1000
      events.push(
        makeEvent({
          id: `B-T${String(i + 1).padStart(2, '0')}-${String(j + 1).padStart(2, '0')}`,
          batchName,
          batchIndex: PHASE1 + i + 1,
          process,
          occurredAt,
          arrivedAt,
          rng,
        }),
      )
    }
    addDeliver(events, ri(rng, 750, 1150))
  }

  return {
    id: 'midbackfill',
    name: '样例二 · 翻到中段连续补旧',
    shortName: '中段补录',
    tagline: '翻到中段触发 22 条补旧归位，并更正一条已展开记录',
    description:
      '专为演示滚动锚定与“回来找补到的条目”设计：前段事件快速送达后暂停在触发点；当你翻到列表中段（或点右侧「模拟翻到中段」），系统会连续把五组迟到旧条按发生时刻插回上下各处，画面文字保持稳定；随后一条你正展开（或被自动展开）的墨色记录被更正，前后值在原卡片留痕。',
    cues,
    eventCount,
    lateCount,
    correctionCount,
  }
}

export function buildScenarios(): Scenario[] {
  return [buildScenarioA(), buildScenarioB()]
}

/**
 * 当更正节拍指向“用户当前已展开的任意条目”时，
 * 为该条目临时生成一条字段更正（取第一个含数字的事实项做确定性微调）。
 */
export function makeAdHocCorrection(ev: ProcessEvent): CorrectionSpec {
  const hash = ev.id.split('').reduce((s, ch) => s + ch.charCodeAt(0), 0)
  const numericFact = ev.facts.find((f) => /\d/.test(f.value))
  if (numericFact) {
    const m = numericFact.value.match(/^(\d+)(.*)$/)
    if (m) {
      const delta = 2 + (hash % 4)
      const next = Number(m[1]) + delta
      return {
        targetId: ev.id,
        field: 'fact',
        factKey: numericFact.key,
        after: `${next}${m[2]}`,
        reason: '演示触发：对当前已展开条目做现场复核，更正实测值',
        at: ev.arrivedAt + 5 * MIN,
      }
    }
  }
  return {
    targetId: ev.id,
    field: 'summary',
    after: `${ev.summary}（课后复核：结论不变，补充现场复核记录）`,
    reason: '演示触发：对当前已展开条目补充复核说明',
    at: ev.arrivedAt + 5 * MIN,
  }
}
