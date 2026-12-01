/**
 * 复核台全局状态：
 *  - 每场比赛一个 Session（决策数据 + 操作事务日志）
 *  - 所有人工操作都记为事务（含正向补丁与逆向补丁）
 *  - 单道撤回 = 回滚最近一条涉及该泳道的未撤回事务；
 *    跨泳道改派事务的 lanes 含两侧，从任一道撤回都会整体回滚两侧
 *  - 完赛确认按“结果签名”生效：对位变化后签名不一致即自动回到待复核
 */
import { reactive, ref } from 'vue'
import { MEET, PRE_CONFIRMED, RACES, RAW_SIGNALS } from '../data/meet'
import { applyPatch, buildSignalViews, fmtTime, resolveLane, validateSupplement } from '../engine/timing'
import type {
  Confirmation,
  Exclusion,
  ReviewData,
  Supplement,
  TxRecord,
} from '../types'

export interface Session {
  race: (typeof RACES)[number]
  raw: (typeof RAW_SIGNALS)[number][]
  data: ReviewData
  txns: TxRecord[]
}

export interface ToastItem {
  id: number
  kind: 'info' | 'success' | 'error'
  text: string
}

export interface DrawerTarget {
  raceId: string
  lane: number
  cpId: string
}
export interface AddTarget {
  raceId: string
  lane: number
  cpId: string | null
}
export interface ReassignTarget {
  raceId: string
  signalId: string
}

export interface AddSupplementInput {
  lane: number
  checkpointId: string
  t: number
  reason: string
  source: string
}

function emptyData(): ReviewData {
  return { laneOverrides: {}, pins: {}, excluded: {}, supplements: [], confirmed: {} }
}

function nowLabel(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

class ReviewStore {
  activeRaceId = ref<string>(RACES[0].id)
  sessions: Record<string, Session> = {}
  toasts = reactive<ToastItem[]>([])
  ui = reactive({
    drawer: null as DrawerTarget | null,
    add: null as AddTarget | null,
    reassign: null as ReassignTarget | null,
    rawTab: 'raw' as 'raw' | 'log',
    selectedSignalId: null as string | null,
    focusLane: 0,
    focusCpId: null as string | null,
    focusNonce: 0,
    guideOpen: true,
  })

  private txSeq = 0
  private addSeq = 0
  private toastSeq = 0

  constructor() {
    for (const race of RACES) {
      const data = reactive<ReviewData>(emptyData())
      const session = reactive<Session>({
        race,
        raw: RAW_SIGNALS.filter((s) => s.raceId === race.id),
        data,
        txns: [],
      })
      this.sessions[race.id] = session

      // 预置：演习前值班计时员已确认的泳道（按初始对位签名写入）
      for (const lane of PRE_CONFIRMED[race.id] ?? []) {
        const views = buildSignalViews(race, session.raw, data)
        const res = resolveLane(race, lane, views, data)
        if (res.complete) {
          data.confirmed[lane] = {
            signature: res.signature,
            at: '演习前预置确认',
            operator: MEET.operator,
          }
        }
      }
    }
  }

  // ---------- 基础访问 ----------

  get activeSession(): Session {
    return this.sessions[this.activeRaceId.value]
  }

  sessionOf(raceId: string): Session {
    return this.sessions[raceId]
  }

  views(session: Session) {
    return buildSignalViews(session.race, session.raw, session.data)
  }

  resolution(session: Session, lane: number) {
    return resolveLane(session.race, lane, this.views(session), session.data)
  }

  /** 泳道确认状态：签名与当前结果一致才算“已确认有效” */
  laneConfirmState(session: Session, lane: number): {
    confirmed: boolean
    stale: boolean
    confirmation: Confirmation | null
    signature: string
  } {
    const res = this.resolution(session, lane)
    const conf = session.data.confirmed[lane] ?? null
    const confirmed = Boolean(conf && conf.signature === res.signature)
    return { confirmed, stale: Boolean(conf && !confirmed), confirmation: conf, signature: res.signature }
  }

  setRace(raceId: string) {
    if (!this.sessions[raceId]) return
    this.activeRaceId.value = raceId
    this.ui.drawer = null
    this.ui.add = null
    this.ui.reassign = null
    this.ui.selectedSignalId = null
  }

  // ---------- 提示 ----------

  toast(text: string, kind: ToastItem['kind'] = 'info') {
    const id = ++this.toastSeq
    this.toasts.push({ id, kind, text })
    setTimeout(() => {
      const idx = this.toasts.findIndex((t) => t.id === id)
      if (idx >= 0) this.toasts.splice(idx, 1)
    }, 4200)
  }

  // ---------- 事务 ----------

  private commit(session: Session, rec: Omit<TxRecord, 'id' | 'at' | 'undone' | 'timeLabel'>): TxRecord {
    const txn: TxRecord = {
      ...rec,
      id: `TX-${String(++this.txSeq).padStart(4, '0')}`,
      at: this.txSeq,
      undone: false,
      timeLabel: nowLabel(),
    }
    for (const p of txn.patches) applyPatch(session.data, p)
    session.txns.push(txn)
    return txn
  }

  /** 人工选定某节点采用的信号（候选级联预览后确认） */
  chooseCandidate(raceId: string, lane: number, cpId: string, signalId: string): boolean {
    const session = this.sessions[raceId]
    const cp = session.race.checkpoints.find((c) => c.id === cpId)
    if (!cp) return false
    const key = `${lane}:${cpId}`
    const old = session.data.pins[key] ?? null
    if (old === signalId) {
      this.toast('该信号已是本趟采用项', 'info')
      return true
    }
    this.commit(session, {
      kind: 'choose',
      label: `采用 ${signalId} 为 ${lane} 道「${cp.label}」`,
      lanes: [lane],
      patches: [{ type: 'pin', key, value: signalId }],
      inverse: [{ type: 'pin', key, value: old }],
    })
    this.toast(`已采用 ${signalId}；${lane} 道后续趟次已按新选择重算`, 'success')
    return true
  }

  /** 弃用 / 恢复一条信号（标记疑似重复或人工排除） */
  toggleExcluded(raceId: string, signalId: string, reason?: string): void {
    const session = this.sessions[raceId]
    const view = this.views(session).find((v) => v.id === signalId)
    const lane = view?.lane ?? session.raw.find((r) => r.id === signalId)?.rawLane ?? 0
    const existing = session.data.excluded[signalId]
    if (existing) {
      this.commit(session, {
        kind: 'exclude',
        label: `恢复信号 ${signalId} 参与对位`,
        lanes: [lane].filter(Boolean),
        patches: [{ type: 'exclude', signalId, value: null }],
        inverse: [{ type: 'exclude', signalId, value: existing }],
      })
      this.toast(`已恢复 ${signalId}`, 'success')
      return
    }
    const ex: Exclusion = {
      signalId,
      reason: reason ?? '人工判定为假触板/重复信号，不参与对位',
      at: this.txSeq + 1,
    }
    this.commit(session, {
      kind: 'exclude',
      label: `弃用信号 ${signalId}（${reason ?? '疑似重复'}）`,
      lanes: [lane].filter(Boolean),
      patches: [{ type: 'exclude', signalId, value: ex }],
      inverse: [{ type: 'exclude', signalId, value: null }],
    })
    this.toast(`已标记 ${signalId} 为不采用`, 'success')
  }

  /** 补登漏掉的一次信号；校验不通过则不落库 */
  addSupplement(raceId: string, input: AddSupplementInput): { ok: boolean; errors: string[] } {
    const session = this.sessions[raceId]
    const race = session.race
    const views = this.views(session)
    const check = validateSupplement(race, input.lane, input.t, input.checkpointId, views, session.data)
    if (!check.ok) {
      this.toast(`补登无法采用：${check.errors[0]}`, 'error')
      return { ok: false, errors: check.errors }
    }
    const cp = race.checkpoints.find((c) => c.id === input.checkpointId)
    if (!cp) return { ok: false, errors: ['节点不存在'] }
    const id = `ADD-${raceId}-${String(++this.addSeq).padStart(3, '0')}`
    const supp: Supplement = {
      id,
      raceId,
      lane: input.lane,
      t: input.t,
      checkpointId: input.checkpointId,
      reason: input.reason.trim(),
      source: input.source,
      createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
      operator: MEET.operator,
    }
    const key = `${input.lane}:${input.checkpointId}`
    const oldPin = session.data.pins[key] ?? null
    this.commit(session, {
      kind: 'add',
      label: `补登 ${fmtTime(input.t)} → ${input.lane}道「${cp.label}」（${input.source}）`,
      lanes: [input.lane],
      patches: [
        { type: 'addSupplement', supplement: supp },
        { type: 'pin', key, value: id },
      ],
      inverse: [
        { type: 'pin', key, value: oldPin },
        { type: 'removeSupplement', id },
      ],
    })
    this.toast(`补登 ${id} 已登记并采用为「${cp.label}」`, 'success')
    return { ok: true, errors: [] }
  }

  /** 改派信号到另一条泳道（返回两侧受影响分段预览所需数据） */
  simulateReassign(raceId: string, signalId: string, targetLane: number) {
    const session = this.sessions[raceId]
    const raw = session.raw.find((r) => r.id === signalId)
    if (!raw) return null
    const fromLane = session.data.laneOverrides[signalId] ?? raw.rawLane
    const hypothetical: ReviewData = {
      ...session.data,
      laneOverrides: { ...session.data.laneOverrides, [signalId]: targetLane },
    }
    const beforeViews = this.views(session)
    const afterViews = buildSignalViews(session.race, session.raw, hypothetical)
    const beforeFrom = resolveLane(session.race, fromLane, beforeViews, session.data)
    const afterFrom = resolveLane(session.race, fromLane, afterViews, hypothetical)
    const beforeTo = resolveLane(session.race, targetLane, beforeViews, session.data)
    const afterTo = resolveLane(session.race, targetLane, afterViews, hypothetical)
    return { raw, fromLane, targetLane, beforeFrom, afterFrom, beforeTo, afterTo }
  }

  /** 确认改派事务：一条事务同时影响两侧泳道 */
  reassignSignal(raceId: string, signalId: string, targetLane: number): { ok: boolean; error?: string } {
    const session = this.sessions[raceId]
    const raw = session.raw.find((r) => r.id === signalId)
    if (!raw) return { ok: false, error: '未找到该原始信号' }
    const fromLane = session.data.laneOverrides[signalId] ?? raw.rawLane
    if (targetLane === fromLane) return { ok: false, error: '目标泳道与当前有效泳道相同' }
    const hadOverride = Object.prototype.hasOwnProperty.call(session.data.laneOverrides, signalId)
    const oldOverride: number | null = hadOverride ? session.data.laneOverrides[signalId] : null
    this.commit(session, {
      kind: 'reassign',
      label: `改派 ${signalId}：${fromLane}道 → ${targetLane}道`,
      lanes: [fromLane, targetLane].sort((a, b) => a - b),
      patches: [{ type: 'laneOverride', signalId, lane: targetLane }],
      inverse: [{ type: 'laneOverride', signalId, lane: oldOverride }],
    })
    this.toast(`已改派 ${signalId} 至 ${targetLane} 道；${fromLane}、${targetLane} 两道分段已重算`, 'success')
    return { ok: true }
  }

  /** 确认某泳道完赛（要求所有节点都有采用信号） */
  confirmLane(raceId: string, lane: number): boolean {
    const session = this.sessions[raceId]
    const res = this.resolution(session, lane)
    if (!res.complete) {
      this.toast(`${lane} 道仍有缺失节点，暂不能确认完赛`, 'error')
      return false
    }
    const old = session.data.confirmed[lane] ?? null
    if (old && old.signature === res.signature) {
      this.toast(`${lane} 道成绩已是有效确认状态`, 'info')
      return true
    }
    const conf: Confirmation = {
      signature: res.signature,
      at: new Date().toLocaleString('zh-CN', { hour12: false }),
      operator: MEET.operator,
    }
    this.commit(session, {
      kind: 'confirm',
      label: `确认 ${lane} 道完赛成绩 ${fmtTime(res.finalTime)}`,
      lanes: [lane],
      patches: [{ type: 'confirm', lane, value: conf }],
      inverse: [{ type: 'confirm', lane, value: old }],
    })
    this.toast(`${lane} 道完赛已确认，成绩 ${fmtTime(res.finalTime)}`, 'success')
    return true
  }

  /** 单道撤回：回滚最近一条涉及该泳道且未撤回的事务 */
  undoLane(raceId: string, lane: number): void {
    const session = this.sessions[raceId]
    const txn = [...session.txns].reverse().find((t) => !t.undone && t.lanes.includes(lane))
    if (!txn) {
      this.toast(`${lane} 道最近没有可撤回的人工操作`, 'info')
      return
    }
    this.undoTxn(session, txn)
  }

  /** 撤回指定事务（操作记录面板使用；跨泳道事务整体回滚） */
  undoTxn(session: Session, txn: TxRecord): void {
    if (txn.undone) return
    for (const p of txn.inverse) applyPatch(session.data, p)
    txn.undone = true
    const cross = txn.lanes.length > 1
    this.toast(
      `已撤回「${txn.label}」${cross ? `；跨泳道操作，${txn.lanes.join('、')} 道已一起回滚` : ''}`,
      'success',
    )
  }

  /** 重置一场练习赛到初始模拟状态（含预置确认） */
  resetRace(raceId: string): void {
    const race = RACES.find((r) => r.id === raceId)
    const session = this.sessions[raceId]
    if (!race || !session) return
    const fresh = reactive<ReviewData>(emptyData())
    for (const lane of PRE_CONFIRMED[raceId] ?? []) {
      const views = buildSignalViews(race, session.raw, fresh)
      const res = resolveLane(race, lane, views, fresh)
      if (res.complete) {
        fresh.confirmed[lane] = { signature: res.signature, at: '演习前预置确认', operator: MEET.operator }
      }
    }
    session.data = fresh
    session.txns.splice(0, session.txns.length)
    this.ui.drawer = null
    this.ui.add = null
    this.ui.reassign = null
    this.ui.selectedSignalId = null
    this.toast(`「${race.name}」已重置为初始模拟数据`, 'info')
  }

  // ---------- 界面联动 ----------

  openDrawer(raceId: string, lane: number, cpId: string) {
    this.ui.drawer = { raceId, lane, cpId }
  }
  closeDrawer() {
    this.ui.drawer = null
  }
  openAdd(raceId: string, lane: number, cpId: string | null = null) {
    this.ui.add = { raceId, lane, cpId }
  }
  closeAdd() {
    this.ui.add = null
  }
  openReassign(raceId: string, signalId: string) {
    this.ui.reassign = { raceId, signalId }
  }
  closeReassign() {
    this.ui.reassign = null
  }
  selectSignal(id: string | null) {
    this.ui.selectedSignalId = id
  }
  focusLaneNode(lane: number, cpId: string | null = null) {
    this.ui.focusLane = lane
    this.ui.focusCpId = cpId
    this.ui.focusNonce += 1
  }
}

export const store = new ReviewStore()
