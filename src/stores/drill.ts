import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  Attachment,
  AuditEvent,
  ContentBlob,
  Manuscript,
  SimConfig,
  SlotEntry,
  SlotKind,
  UploadTask,
} from '../models'
import {
  DEFAULT_SIM_CONFIG,
  INITIAL_MANUSCRIPTS,
  MAX_CONCURRENT,
  SLOT_DEFS,
  STORAGE_KEY,
} from '../constants'
import { MockServer, type UploadHandle } from '../services/mockServer'
import { uid } from '../utils/id'

interface PersistedState {
  manuscripts: Manuscript[]
  attachments: Attachment[]
  tasks: UploadTask[]
  audit: AuditEvent[]
  activeManuscriptId: string
  simConfig: SimConfig
}

const TERMINAL = new Set(['confirmed', 'cancelled'])
/** 刷新页面时需要被判定为中断的在途状态(失败/不确定本身已有明确去向,不在此列) */
const IN_FLIGHT = new Set(['waiting', 'uploading'])
/** 未完成面板要列出的状态:在途、失败、回执待对账;已确认和已主动取消不列 */
const OPEN_STATUSES = new Set(['waiting', 'uploading', 'failed', 'uncertain'])

function cloneInitialManuscripts(): Manuscript[] {
  return INITIAL_MANUSCRIPTS.map((m) => ({ ...m, entries: [] }))
}

export const useDrillStore = defineStore('drill', () => {
  // ---------- 状态 ----------
  const manuscripts = ref<Manuscript[]>(cloneInitialManuscripts())
  const attachments = ref<Attachment[]>([])
  const tasks = ref<UploadTask[]>([])
  const audit = ref<AuditEvent[]>([])
  const activeManuscriptId = ref(INITIAL_MANUSCRIPTS[0].id)
  const simConfig = ref<SimConfig>({ ...DEFAULT_SIM_CONFIG })
  const server = new MockServer()
  const handles = new Map<string, UploadHandle>()
  let opCounter = 0
  let auditSeq = 0
  let loaded = false

  // ---------- 审计记录 ----------
  function log(
    level: AuditEvent['level'],
    message: string,
    ref?: { manuscriptId?: string; attachmentId?: string | null; taskId?: string | null; opId?: number },
  ): void {
    audit.value.unshift({
      id: ++auditSeq,
      time: Date.now(),
      manuscriptId: ref?.manuscriptId ?? activeManuscriptId.value,
      attachmentId: ref?.attachmentId ?? null,
      taskId: ref?.taskId ?? null,
      opId: ref?.opId ?? 0,
      level,
      message,
    })
    if (audit.value.length > 120) audit.value.length = 120
  }

  // ---------- 持久化 ----------
  function persist(): void {
    if (!loaded) return
    const state: PersistedState = {
      manuscripts: manuscripts.value,
      attachments: attachments.value,
      tasks: tasks.value,
      audit: audit.value,
      activeManuscriptId: activeManuscriptId.value,
      simConfig: simConfig.value,
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  }

  function load(): void {
    if (loaded) return
    loaded = true
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      log('info', '演练初始化:已载入两篇虚构稿件,槽位均为空')
      return
    }
    try {
      const state = JSON.parse(raw) as PersistedState
      manuscripts.value = state.manuscripts.length ? state.manuscripts : cloneInitialManuscripts()
      attachments.value = state.attachments ?? []
      tasks.value = state.tasks ?? []
      audit.value = state.audit ?? []
      activeManuscriptId.value =
        state.activeManuscriptId && manuscripts.value.some((m) => m.id === state.activeManuscriptId)
          ? state.activeManuscriptId
          : manuscripts.value[0].id
      simConfig.value = { ...DEFAULT_SIM_CONFIG, ...(state.simConfig ?? {}) }
      // 刷新页面等于换了一次网络:在途任务全部失效,模拟服务端也已清空
      let recovered = 0
      for (const task of tasks.value) {
        handles.delete(task.id)
        task.injectChunkFailure ??= false
        if (IN_FLIGHT.has(task.status)) {
          task.status = 'failed'
          task.lastError = '页面刷新,在途传送中断,请手动重试'
          recovered += 1
        }
      }
      opCounter = tasks.value.reduce((max, t) => Math.max(max, t.opId), 0)
      auditSeq = audit.value.reduce((max, e) => Math.max(max, e.id), 0)
      if (recovered > 0) log('warn', `页面恢复:${recovered} 笔在途任务按中断处理,可继续或取消`)
    } catch {
      log('error', '本地存档解析失败,已回到初始状态')
    }
  }

  function resetAll(): void {
    handles.forEach((h) => h.cancel())
    handles.clear()
    server.reset()
    manuscripts.value = cloneInitialManuscripts()
    attachments.value = []
    tasks.value = []
    audit.value = []
    activeManuscriptId.value = manuscripts.value[0].id
    simConfig.value = { ...DEFAULT_SIM_CONFIG }
    opCounter = 0
    auditSeq = 0
    localStorage.removeItem(STORAGE_KEY)
    log('info', '演练已重置,全部记录清空')
  }

  // ---------- 派生数据 ----------
  const activeManuscript = computed(
    () => manuscripts.value.find((m) => m.id === activeManuscriptId.value) ?? manuscripts.value[0],
  )

  function entriesOf(manuscriptId: string, slot: SlotKind): SlotEntry[] {
    const ms = manuscripts.value.find((m) => m.id === manuscriptId)
    return ms ? ms.entries.filter((e) => e.slot === slot).sort((a, b) => a.position - b.position) : []
  }

  function attachmentById(id: string | null): Attachment | undefined {
    return id ? attachments.value.find((a) => a.id === id) : undefined
  }

  function taskOf(attachmentId: string): UploadTask | undefined {
    return tasks.value.find((t) => t.attachmentId === attachmentId && !t.superseded)
  }

  function taskById(id: string): UploadTask | undefined {
    return tasks.value.find((t) => t.id === id)
  }

  function slotIsFull(manuscriptId: string, slot: SlotKind): boolean {
    return entriesOf(manuscriptId, slot).length >= SLOT_DEFS[slot].max
  }

  /** 最后一排“完成检查单”:已确认且仍挂在槽位上的内容,按槽位顺序 */
  const confirmedChecklist = computed(() => {
    const ms = activeManuscript.value
    return ms.entries
      .slice()
      .sort((a, b) => a.slot.localeCompare(b.slot) || a.position - b.position)
      .map((entry) => {
        const att = attachmentById(entry.attachmentId)
        const task = att ? taskOf(att.id) : undefined
        return { entry, attachment: att, task }
      })
      .filter((row) => row.task?.status === 'confirmed')
  })

  /** 未完成项:槽位上还没确认的任务 */
  const pendingTasks = computed(() => {
    const ms = activeManuscript.value
    const liveIds = new Set(ms.entries.map((e) => e.attachmentId).filter(Boolean))
    return tasks.value.filter((t) => !t.superseded && !t.detached && liveIds.has(t.attachmentId) && OPEN_STATUSES.has(t.status))
  })

  const runningCount = computed(
    () => tasks.value.filter((t) => !t.superseded && !t.detached && t.status === 'uploading').length,
  )

  // ---------- 槽位操作 ----------
  function addEntry(slot: SlotKind, content: ContentBlob): string | null {
    const ms = activeManuscript.value
    if (slotIsFull(ms.id, slot)) return `${SLOT_DEFS[slot].label}位置已满(上限 ${SLOT_DEFS[slot].max} 份)`
    const sameSlot = entriesOf(ms.id, slot)
    const entry: SlotEntry = {
      entryId: uid('entry'),
      slot,
      position: sameSlot.length,
      attachmentId: null,
    }
    const attachment: Attachment = {
      id: uid('att'),
      manuscriptId: ms.id,
      slot,
      content,
      taskId: '',
      createdAt: Date.now(),
    }
    entry.attachmentId = attachment.id
    ms.entries.push(entry)
    attachments.value.push(attachment)
    log('info', `在${SLOT_DEFS[slot].label}位置加入「${content.fileName}」(指纹 ${content.contentHash})`, {
      attachmentId: attachment.id,
    })
    startTask(attachment)
    persist()
    return null
  }

  function replaceEntry(entryId: string, content: ContentBlob): void {
    const ms = activeManuscript.value
    const entry = ms.entries.find((e) => e.entryId === entryId)
    if (!entry) return
    const oldAtt = attachmentById(entry.attachmentId)
    if (oldAtt) detachAttachment(oldAtt, `位置被新文件「${content.fileName}」替换`)

    const attachment: Attachment = {
      id: uid('att'),
      manuscriptId: ms.id,
      slot: entry.slot,
      content,
      taskId: '',
      createdAt: Date.now(),
    }
    entry.attachmentId = attachment.id
    attachments.value.push(attachment)
    log('info', `替换${SLOT_DEFS[entry.slot].label}第 ${entry.position + 1} 格为「${content.fileName}」(指纹 ${content.contentHash})`, {
      attachmentId: attachment.id,
    })
    startTask(attachment)
    persist()
  }

  function removeEntry(entryId: string): void {
    const ms = activeManuscript.value
    const idx = ms.entries.findIndex((e) => e.entryId === entryId)
    if (idx < 0) return
    const entry = ms.entries[idx]
    const att = attachmentById(entry.attachmentId)
    if (att) detachAttachment(att, '附件被删除')
    ms.entries.splice(idx, 1)
    // 重排剩余位置
    ms.entries
      .filter((e) => e.slot === entry.slot)
      .sort((a, b) => a.position - b.position)
      .forEach((e, i) => (e.position = i))
    log('warn', `移除${SLOT_DEFS[entry.slot].label}第 ${entry.position + 1} 格`)
    persist()
  }

  /** 槽位删/换时把旧附件与当前位置脱钩:在途的不硬停,旧结果只进审计记录 */
  function detachAttachment(att: Attachment, reason: string): void {
    const task = taskOf(att.id)
    if (task) {
      task.detached = true
      const verb = TERMINAL.has(task.status) ? '其结果不再影响当前位置' : '在途结果回来后只保留记录'
      log('warn', `「${att.content.fileName}」脱钩:${reason},${verb}`, {
        attachmentId: att.id,
        taskId: task.id,
        opId: task.opId,
      })
    }
  }

  // ---------- 任务生命周期 ----------
  function nextOpId(): number {
    return ++opCounter
  }

  function startTask(att: Attachment, resumeFrom = 0, retryOf?: UploadTask): UploadTask {
    const opId = nextOpId()
    const task: UploadTask = {
      id: uid('task'),
      manuscriptId: att.manuscriptId,
      attachmentId: att.id,
      // 重试沿用旧任务的耗时/分片数快照,但清掉故障模式:重试不再丢分片或丢回执
      config: retryOf
        ? { ...retryOf.config, mode: 'none' }
        : { ...simConfig.value },
      status: 'waiting',
      sentChunks: resumeFrom,
      totalChunks: retryOf?.totalChunks ?? simConfig.value.totalChunks,
      lastError: '',
      opId,
      detached: false,
      superseded: false,
      serverMissing: false,
      // 分片失败只在首次尝试注入一次,重试不再失败
      injectChunkFailure: !retryOf,
      updatedAt: Date.now(),
    }
    att.taskId = task.id
    tasks.value.push(task)
    log(
      'info',
      retryOf
        ? `重试「${att.content.fileName}」:从第 ${resumeFrom + 1} 片续传,旧任务 #${retryOf.opId} 留档`
        : `排队传送「${att.content.fileName}」,共 ${task.totalChunks} 片,操作 #${opId}`,
      { manuscriptId: att.manuscriptId, attachmentId: att.id, taskId: task.id, opId },
    )
    pump()
    return task
  }

  function pump(): void {
    const live = tasks.value.filter((t) => !t.superseded && !t.detached && t.status === 'waiting')
    const slots = MAX_CONCURRENT - runningCount.value
    for (let i = 0; i < Math.min(slots, live.length); i++) beginUpload(live[i])
  }

  function beginUpload(task: UploadTask): void {
    const att = attachmentById(task.attachmentId)
    if (!att) return
    task.status = 'uploading'
    task.updatedAt = Date.now()
    const expectedOp = task.opId
    const resumeFrom = task.sentChunks

    const handle = server.upload({
      contentHash: att.content.contentHash,
      fileName: att.content.fileName,
      size: att.content.size,
      config: task.config,
      resumeFrom,
      injectChunkFailure: task.injectChunkFailure,
      callbacks: {
        onProgress: (sent) => {
          const fresh = taskById(task.id)
          if (!fresh || fresh.opId !== expectedOp || fresh.superseded) {
            log('info', `收到过时进度(#${expectedOp},${sent}/${task.totalChunks}),已忽略`, {
              manuscriptId: task.manuscriptId,
              attachmentId: task.attachmentId,
              taskId: task.id,
              opId: expectedOp,
            })
            return
          }
          fresh.sentChunks = sent
          fresh.updatedAt = Date.now()
          persist()
        },
        onConfirmed: (file) => {
          handles.delete(task.id)
          const fresh = taskById(task.id)
          if (!fresh || fresh.opId !== expectedOp || fresh.superseded) return
          fresh.status = 'confirmed'
          fresh.serverFileId = file.serverId
          fresh.updatedAt = Date.now()
          persist()
          if (fresh.detached) {
            log('success', `迟到的确认:「${att.content.fileName}」其实已送达(${file.serverId}),但位置已变更,仅留存记录`, {
              manuscriptId: task.manuscriptId,
              attachmentId: att.id,
              taskId: task.id,
              opId: expectedOp,
            })
          } else {
            log('success', `「${att.content.fileName}」传送完成并确认,服务端编号 ${file.serverId}`, {
              manuscriptId: task.manuscriptId,
              attachmentId: att.id,
              taskId: task.id,
              opId: expectedOp,
            })
          }
          pump()
        },
        onAckLost: () => {
          handles.delete(task.id)
          const fresh = taskById(task.id)
          if (!fresh || fresh.opId !== expectedOp || fresh.superseded) return
          fresh.status = 'uncertain'
          fresh.updatedAt = Date.now()
          persist()
          log('warn', `「${att.content.fileName}」分片全部发完,但回执丢失,请先对账再决定是否重传`, {
            manuscriptId: task.manuscriptId,
            attachmentId: att.id,
            taskId: task.id,
            opId: expectedOp,
          })
          pump()
        },
        onError: (message, cancelled) => {
          handles.delete(task.id)
          const fresh = taskById(task.id)
          if (!fresh || fresh.opId !== expectedOp || fresh.superseded) return
          fresh.status = 'cancelled'
          if (!cancelled) fresh.status = 'failed'
          fresh.lastError = message
          fresh.updatedAt = Date.now()
          persist()
          log(cancelled ? 'info' : 'error', `「${att.content.fileName}」${message}`, {
            manuscriptId: task.manuscriptId,
            attachmentId: att.id,
            taskId: task.id,
            opId: expectedOp,
          })
          pump()
        },
      },
    })
    handles.set(task.id, handle)
  }

  function retryTask(taskId: string): void {
    const old = taskById(taskId)
    if (!old || !['failed', 'cancelled', 'uncertain'].includes(old.status)) return
    const att = attachmentById(old.attachmentId)
    if (!att) return

    // uncertain 必须先对账;这里只处理 failed/cancelled
    if (old.status === 'uncertain') {
      log('warn', '回执状态未明,请先点“对账确认”再决定重传', { taskId: old.id })
      return
    }

    old.superseded = true
    handles.delete(old.id)
    // 服务端确认没收到则从第 1 片重来,否则只重传未确认的分片
    const resumeFrom = old.serverMissing ? 0 : old.sentChunks
    startTask(att, resumeFrom, old)
    persist()
  }

  /** 回执丢失后的对账:问服务端到底收没收到 */
  function reconcileTask(taskId: string): void {
    const task = taskById(taskId)
    if (!task || task.status !== 'uncertain') return
    const att = attachmentById(task.attachmentId)
    if (!att) return
    const found = server.reconcile(att.content.contentHash)
    if (found) {
      task.status = 'confirmed'
      task.serverFileId = found.serverId
      task.updatedAt = Date.now()
      log('success', `对账成功:服务端确有「${att.content.fileName}」(${found.serverId}),无需重传`, {
        manuscriptId: task.manuscriptId,
        attachmentId: att.id,
        taskId: task.id,
        opId: task.opId,
      })
    } else {
      task.status = 'failed'
      task.serverMissing = true
      task.sentChunks = 0
      task.lastError = '对账确认服务端没有收到,需从头重传'
      task.updatedAt = Date.now()
      log('error', `对账确认:服务端查无「${att.content.fileName}」,已重置为从第 1 片重传`, {
        manuscriptId: task.manuscriptId,
        attachmentId: att.id,
        taskId: task.id,
        opId: task.opId,
      })
    }
    persist()
  }

  function cancelTask(taskId: string): void {
    const task = taskById(taskId)
    if (!task || TERMINAL.has(task.status)) return
    const handle = handles.get(taskId)
    if (handle) {
      handle.cancel()
      return // onError 回调里统一落状态与审计
    }
    // 排队中、未开始的任务直接取消
    task.status = 'cancelled'
    task.lastError = '排队阶段已取消'
    task.updatedAt = Date.now()
    const att = attachmentById(task.attachmentId)
    log('info', `「${att?.content.fileName ?? taskId}」排队任务已取消`, {
      manuscriptId: task.manuscriptId,
      attachmentId: task.attachmentId,
      taskId,
      opId: task.opId,
    })
    persist()
    pump()
  }

  /** 继续当前稿件所有未完成项(失败的重传、等待/中断的重新排队) */
  function continuePending(): void {
    const list = pendingTasks.value.slice()
    for (const task of list) {
      if (task.status === 'failed' || task.status === 'cancelled') retryTask(task.id)
      else if (task.status === 'waiting') pump()
    }
    const uncertain = tasks.value.filter(
      (t) => !t.superseded && !t.detached && t.status === 'uncertain' && activeManuscript.value.entries.some((e) => e.attachmentId === t.attachmentId),
    )
    if (uncertain.length) log('info', `另有 ${uncertain.length} 笔回执丢失任务,需先对账后才能继续`)
  }

  function updateSimConfig(patch: Partial<SimConfig>): void {
    simConfig.value = { ...simConfig.value, ...patch }
    log('info', `模拟参数已调整(只对之后新任务生效):${JSON.stringify(patch)}`)
    persist()
  }

  function switchManuscript(id: string): void {
    if (!manuscripts.value.some((m) => m.id === id)) return
    activeManuscriptId.value = id
    log('info', `切换到稿件「${manuscripts.value.find((m) => m.id === id)?.title}」`)
    persist()
  }

  return {
    // state
    manuscripts,
    attachments,
    tasks,
    audit,
    activeManuscriptId,
    simConfig,
    // getters
    activeManuscript,
    confirmedChecklist,
    pendingTasks,
    runningCount,
    // lifecycle / persistence
    load,
    resetAll,
    persist,
    // queries
    entriesOf,
    attachmentById,
    taskOf,
    taskById,
    slotIsFull,
    // slot ops
    addEntry,
    replaceEntry,
    removeEntry,
    // task ops
    retryTask,
    reconcileTask,
    cancelTask,
    continuePending,
    updateSimConfig,
    switchManuscript,
  }
})
