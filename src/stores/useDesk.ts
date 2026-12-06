import { reactive } from 'vue'
import { getSeal, type SealDef } from '../seals'

/**
 * 每个练习页一个 StampDesk：
 * - stamps：纸上真正落下的印章（含已撤销标记）
 * - logs：操作记录（含手势轨迹与最终触发项）
 * - currentSeals：每个 StampButton 实例（stationId）当前选用的章名
 * - longPressMs：本页独立的长按时长设置（持久化到 localStorage）
 */

export type PageId = 'scroll' | 'dense'

export type StampSource = 'tap' | 'keyboard' | 'repro'

export interface StampMark {
  id: string
  pageId: PageId
  stationId: string
  stationLabel: string
  sealId: string
  sealName: string
  color: string
  face: string
  shape: SealDef['shape']
  /** 相对于纸的位置（0~1），渲染时换算成百分比 */
  rx: number
  ry: number
  rotation: number
  scale: number
  at: number
  source: StampSource
  gestureId: number | null
  removed: boolean
}

export type LogKind =
  | 'press-start'
  | 'longpress-open'
  | 'highlight'
  | 'tap-stamp'
  | 'pick-drag'
  | 'pick-tap'
  | 'pick-keyboard'
  | 'menu-stay'
  | 'cancel-pick'
  | 'abort-gesture'
  | 'click-suppressed'
  | 'undo'
  | 'clear-paper'
  | 'clear-logs'
  | 'setting'
  | 'repro'

export type LogTone = 'stamp' | 'pick' | 'cancel' | 'trace' | 'action' | 'repro'

export interface LogEntry {
  id: string
  pageId: PageId
  at: number
  stationId: string
  stationLabel: string
  kind: LogKind
  tone: LogTone
  message: string
  sealId?: string
  sealName?: string
  stampId?: string
  gestureId?: number | null
}

export interface DeskState {
  pageId: PageId
  longPressMs: number
  currentSeals: Record<string, string>
  stamps: StampMark[]
  logs: LogEntry[]
  logSeq: number
  stampSeq: number
}

const STORAGE_KEY = 'stamp-gesture-practice:settings:v1'

function loadDuration(pageId: PageId, fallback: number): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<Record<PageId, number>>
    const v = parsed[pageId]
    if (typeof v === 'number' && v >= 120 && v <= 1500) return v
  } catch {
    /* 隐私模式等场景下忽略 */
  }
  return fallback
}

function persistDuration(pageId: PageId, ms: number): void {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    parsed[pageId] = ms
    localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed))
  } catch {
    /* ignore */
  }
}

const desks = new Map<PageId, DeskState>()
/** 纸张 DOM 元素由 StampPaper 注册，盖章时用来计算落点 */
const paperEls = new Map<PageId, HTMLElement>()

export function registerPaper(pageId: PageId, el: HTMLElement | null): void {
  if (el) paperEls.set(pageId, el)
  else paperEls.delete(pageId)
}

export function useDesk(pageId: PageId): DeskState {
  let desk = desks.get(pageId)
  if (!desk) {
    desk = reactive<DeskState>({
      pageId,
      // 两页默认时长不同，方便分别试边界
      longPressMs: loadDuration(pageId, pageId === 'scroll' ? 420 : 300),
      currentSeals: {},
      stamps: [],
      logs: [],
      logSeq: 0,
      stampSeq: 0,
    })
    desks.set(pageId, desk)
  }
  return desk
}

export function setLongPressMs(desk: DeskState, ms: number, announce = true): void {
  desk.longPressMs = Math.round(ms)
  persistDuration(desk.pageId, desk.longPressMs)
  if (announce) {
    addLog(desk, {
      stationId: 'page',
      stationLabel: '练习页',
      kind: 'setting',
      tone: 'action',
      message: `长按时长调整为 ${desk.longPressMs}ms（本页独立）`,
    })
  }
}

export function currentSealId(desk: DeskState, stationId: string): string {
  return desk.currentSeals[stationId] ?? 'yang'
}

export function setStationSeal(desk: DeskState, stationId: string, sealId: string): void {
  desk.currentSeals[stationId] = sealId
}

let logIdSeq = 0

export function addLog(
  desk: DeskState,
  input: Omit<LogEntry, 'id' | 'pageId' | 'at'> & { at?: number },
): LogEntry {
  const entry: LogEntry = {
    id: `log-${++logIdSeq}-${Date.now().toString(36)}`,
    pageId: desk.pageId,
    at: input.at ?? Date.now(),
    ...input,
  }
  desk.logs.unshift(entry)
  // 限制记录长度，避免长时间练习后无限增长
  if (desk.logs.length > 400) desk.logs.splice(400)
  return entry
}

export interface StampInput {
  stationId: string
  stationLabel: string
  sealId: string
  source: StampSource
  gestureId?: number | null
}

/** 真正在纸上留下一枚印章，并返回印章记录（日志由调用方写，便于带上文案） */
export function addStamp(desk: DeskState, input: StampInput): StampMark {
  const seal = getSeal(input.sealId)
  // 落点用相对纸张的分数（0~1），纸张尺寸变化 / 换页都不影响渲染；
  // 随机分布在中框区域，模拟真实盖章的位置抖动。
  const rx = 0.1 + Math.random() * 0.8
  const ry = 0.12 + Math.random() * 0.76
  const mark: StampMark = {
    id: `stamp-${++desk.stampSeq}-${Date.now().toString(36)}`,
    pageId: desk.pageId,
    stationId: input.stationId,
    stationLabel: input.stationLabel,
    sealId: seal.id,
    sealName: seal.name,
    color: seal.color,
    face: seal.face,
    shape: seal.shape,
    rx,
    ry,
    rotation: Math.round(-14 + Math.random() * 28),
    scale: 0.88 + Math.random() * 0.24,
    at: Date.now(),
    source: input.source,
    gestureId: input.gestureId ?? null,
    removed: false,
  }
  desk.stamps.push(mark)
  return mark
}

export function undoLastStamp(desk: DeskState): StampMark | null {
  const target = [...desk.stamps].reverse().find((s) => !s.removed)
  if (!target) return null
  target.removed = true
  addLog(desk, {
    stationId: target.stationId,
    stationLabel: target.stationLabel,
    kind: 'undo',
    tone: 'action',
    message: `撤销了「${target.sealName}」印章（${target.id}）`,
    sealId: target.sealId,
    sealName: target.sealName,
    stampId: target.id,
  })
  return target
}

export function clearPaper(desk: DeskState): number {
  const active = desk.stamps.filter((s) => !s.removed)
  for (const s of active) s.removed = true
  addLog(desk, {
    stationId: 'page',
    stationLabel: '练习纸',
    kind: 'clear-paper',
    tone: 'action',
    message: `清空练习纸，移除 ${active.length} 枚印章（记录保留用于对账）`,
  })
  return active.length
}

export function clearLogs(desk: DeskState): void {
  desk.logs.splice(0, desk.logs.length)
  addLog(desk, {
    stationId: 'page',
    stationLabel: '操作记录',
    kind: 'clear-logs',
    tone: 'trace',
    message: '操作记录已清空',
  })
}

export interface AuditResult {
  activeStamps: number
  stampLogs: number
  problems: string[]
  ok: boolean
}

/**
 * 对账：每枚在场印章必须恰好有一条 tap-stamp 记录且 stampId 对应；
 * 每条盖章记录指向的章必须在场，或已有 undo 记录解释其消失。
 */
export function auditDesk(desk: DeskState): AuditResult {
  const active = desk.stamps.filter((s) => !s.removed)
  const stampLogs = desk.logs.filter((l) => l.kind === 'tap-stamp')
  const problems: string[] = []

  for (const m of active) {
    const matches = stampLogs.filter((l) => l.stampId === m.id)
    if (matches.length === 0) problems.push(`印章 ${m.id}（${m.sealName}）缺少盖章记录`)
    if (matches.length > 1) problems.push(`印章 ${m.id} 有 ${matches.length} 条盖章记录`)
  }
  for (const l of stampLogs) {
    const m = desk.stamps.find((s) => s.id === l.stampId)
    if (!m) {
      problems.push(`记录 ${l.id} 指向的印章 ${l.stampId} 不存在`)
    } else if (m.removed) {
      const undone = desk.logs.some((u) => u.kind === 'undo' && u.stampId === m.id)
      const cleared = desk.logs.some((c) => c.kind === 'clear-paper')
      if (!undone && !cleared) problems.push(`印章 ${m.id} 已消失但没有撤销/清空记录`)
    }
  }
  return {
    activeStamps: active.length,
    stampLogs: stampLogs.length,
    problems,
    ok: problems.length === 0,
  }
}

/** 终端触发项的中文文案，供日志与复现报告共用 */
export function logKindLabel(kind: LogKind): string {
  const map: Record<LogKind, string> = {
    'press-start': '按下',
    'longpress-open': '长按 · 选择出现',
    highlight: '拖动高亮',
    'tap-stamp': '单击盖章',
    'pick-drag': '手势内选章',
    'pick-tap': '松手后点选',
    'pick-keyboard': '键盘选章',
    'menu-stay': '长按松手 · 面板保留',
    'cancel-pick': '取消选择',
    'abort-gesture': '手势中止（滚动/取消/失焦）',
    'click-suppressed': '多余 click 已吞掉',
    undo: '撤销',
    'clear-paper': '清空纸张',
    'clear-logs': '清空记录',
    setting: '设置',
    repro: '复现脚本',
  }
  return map[kind]
}
