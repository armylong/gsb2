import { reactive } from 'vue'
import { getClipDef, clipDuration } from './library'
import { FakeAudioLoader, type AudioLoadError } from './loader'
import { WebAudioSynth } from './synth'
import type { ClipRuntime, LogEntry, QueueState, SynthBackend, Token } from './types'

const TICK_MS = 40
/** 队列中一段失败后，停留多久自动跳到下一段（留出看到错误的时间） */
const QUEUE_FAIL_ADVANCE_MS = 850

export interface AuditionState {
  clips: Record<string, ClipRuntime>
  activeId: string | null
  queue: QueueState | null
  logs: LogEntry[]
  /** 「退出课程 / 关闭组件」后为 true：一切定时器与晚到加载都不得再发声 */
  closed: boolean
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

/** 最后一个 start <= pos 的 token 下标（标亮单元） */
function tokenIndexAt(tokens: Token[], pos: number): number {
  let idx = 0
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].start <= pos + 1e-6) idx = i
    else break
  }
  return idx
}

/**
 * 下一个待触发 token 的下标：第一个 start >= pos（含边界，EPS 容差）的 token。
 * 起点恰为 0 的首个词必须在会话开始后立即参与触发，不能被跳过。
 */
function nextTokenIndexAt(tokens: Token[], pos: number): number {
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].start >= pos - 1e-6) return i
  }
  return tokens.length
}

/**
 * 试听管理器（应用级单例）。
 *
 * 不变量：
 * 1. 全局同一时刻最多一条样音在发声 —— 每次新会话先停掉旧声音与 tick；
 * 2. 每次播放 / 切换 / 恢复都递增 sessionSeq，异步加载回来时若世代过期，
 *    只把样音标记为 ready，绝不开播（晚到的慢准备不会突然响起）；
 * 3. 所有 interval / timeout 都登记，closeCourse 时全部清除，
 *    并令 loader 取消待兑现定时器 —— 关闭 / 离开后没有任何新声音；
 * 4. 组件不持有播放状态、不在挂载时自动播放，页面切换只是卸载 UI，
 *    状态与声音在管理器里延续，回来不会播两次。
 */
export class AuditionManager {
  readonly state: AuditionState = reactive<AuditionState>({
    clips: {},
    activeId: null,
    queue: null,
    logs: [],
    closed: false
  })

  private readonly synth: SynthBackend
  private readonly loader: FakeAudioLoader
  private tickTimer: ReturnType<typeof setInterval> | null = null
  private readonly timeouts = new Set<ReturnType<typeof setTimeout>>()
  /** 播放会话世代：每次开新会话 +1，过期异步回调一律失效 */
  private sessionSeq = 0
  private logSeq = 0
  private lastTickAt = 0

  constructor(synth?: SynthBackend, loader?: FakeAudioLoader) {
    this.synth = synth ?? new WebAudioSynth()
    this.loader = loader ?? new FakeAudioLoader()
  }

  /* ------------------------------ 日志 ------------------------------ */

  log(message: string, kind: LogEntry['kind'] = 'info'): void {
    const entry: LogEntry = { id: ++this.logSeq, at: Date.now(), message, kind }
    this.state.logs.push(entry)
    if (this.state.logs.length > 60) this.state.logs.splice(0, this.state.logs.length - 60)
  }

  /* ---------------------------- 运行期状态 ---------------------------- */

  /** 取（或惰性创建）某条样音的响应式运行状态 */
  runtime(id: string): ClipRuntime {
    let rt = this.state.clips[id]
    if (!rt) {
      const def = getClipDef(id)
      rt = reactive<ClipRuntime>({
        id,
        status: 'idle',
        position: 0,
        duration: clipDuration(def),
        tokenIndex: 0,
        nextToken: 0,
        prepared: false,
        attempts: 0,
        error: null
      })
      this.state.clips[id] = rt
    }
    return rt
  }

  get activeRuntime(): ClipRuntime | null {
    return this.state.activeId ? this.runtime(this.state.activeId) : null
  }

  /* --------------------------- 定时器登记 --------------------------- */

  private schedule(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.timeouts.delete(timer)
      fn()
    }, ms)
    this.timeouts.add(timer)
    return timer
  }

  private stopTick(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer)
      this.tickTimer = null
    }
  }

  private clearAllTimers(): void {
    this.stopTick()
    for (const t of this.timeouts) clearTimeout(t)
    this.timeouts.clear()
  }

  /* --------------------------- 用户主操作 ---------------------------- */

  /**
   * 控件唯一入口：根据当前状态决定 播放 / 暂停 / 重试 / 继续。
   * 列表行按钮、展开说明里的播放器、底部播放条都调它，保证行为与状态同源。
   */
  primaryAction(id: string): void {
    if (this.state.closed) return
    const rt = this.runtime(id)
    if (rt.status === 'loading') return // 准备中：按钮显示忙碌，不重复触发
    if (this.state.activeId === id && rt.status === 'playing') {
      this.pause()
      return
    }
    if (this.state.activeId === id && rt.status === 'paused') {
      this.resume()
      return
    }
    if (rt.status === 'error') {
      void this.play(id) // 失败后点按钮 = 重试
      return
    }
    void this.play(id)
  }

  /** 单条试听（词语按钮 / 段落单独试听 / 失败重试）：清掉队列意图 */
  async play(id: string): Promise<void> {
    if (this.state.closed) return
    this.state.queue = null
    const seq = this.beginSession(id)
    await this.prepareAndStart(id, seq)
  }

  /** 从头依次播放一组 id（例句「依次播放全部」、本地演练） */
  async playQueue(ids: string[], label: string): Promise<void> {
    if (this.state.closed || ids.length === 0) return
    this.state.queue = { label, ids: [...ids], index: 0, active: true, finished: false }
    const seq = this.beginSession(ids[0])
    this.log(`开始队列「${label}」，共 ${ids.length} 段`, 'queue')
    await this.prepareAndStart(ids[0], seq)
  }

  pause(): void {
    if (this.state.closed) return
    const id = this.state.activeId
    if (!id) return
    const rt = this.runtime(id)
    if (rt.status !== 'playing') return
    this.stopTick()
    this.synth.stopAll()
    rt.status = 'paused'
    this.log(`暂停「${getClipDef(id).title}」@ ${rt.position.toFixed(1)}s`)
  }

  resume(): void {
    if (this.state.closed) return
    const id = this.state.activeId
    if (!id) return
    const rt = this.runtime(id)
    if (rt.status !== 'paused') return
    // 拖到终点后按播放：按自然结束处理（队列可进入下一段，单条则变为结束态）
    if (rt.position >= rt.duration - 1e-3) {
      this.handleNaturalEnd(id)
      return
    }
    const seq = ++this.sessionSeq
    this.synth.unlock()
    this.runTransport(id, seq, rt.position)
  }

  /** 拖动进度条（暂停时也可用）：高亮立即与位置对齐 */
  seek(id: string, target: number): void {
    if (this.state.closed) return
    const rt = this.runtime(id)
    const def = getClipDef(id)
    const pos = clamp(target, 0, rt.duration)
    rt.position = pos
    rt.tokenIndex = tokenIndexAt(def.tokens, pos)
    rt.nextToken = nextTokenIndexAt(def.tokens, pos)
    // 拖动会截断当前正在响的音；播放中 tick 会按新位置继续触发后续 token
    this.synth.stopAll()
    if (rt.status === 'ended') rt.status = 'paused'
    if (rt.status === 'playing') this.lastTickAt = performance.now()
  }

  /** 停止并复位某几条样音（演练「重置」用） */
  resetClips(ids: string[]): void {
    this.sessionSeq++
    this.stopTick()
    this.synth.stopAll()
    const idSet = new Set(ids)
    for (const id of ids) {
      const old = this.state.clips[id]
      if (old) delete this.state.clips[id]
    }
    if (this.state.activeId && idSet.has(this.state.activeId)) {
      this.state.activeId = null
    }
    if (this.state.queue && this.state.queue.ids.some((id) => idSet.has(id))) {
      this.state.queue = null
    }
    this.log(`已重置 ${ids.length} 条样音的状态`)
  }

  /**
   * 退出课程 / 关闭组件式总清理：
   * 停声、清 tick 与所有延时、取消假加载定时器、使所有在途异步会话失效。
   * 之后即使有旧 Promise 晚到，也因 closed / 世代过期而不会发声。
   */
  closeCourse(): void {
    this.state.closed = true
    this.sessionSeq++
    this.clearAllTimers()
    this.synth.stopAll()
    this.loader.cancelAll()
    if (this.state.queue) {
      this.state.queue.active = false
    }
    const active = this.state.activeId ? this.runtime(this.state.activeId) : null
    if (active && active.status === 'playing') active.status = 'paused'
    this.log('课程已关闭：播放与全部倒计时 / 加载等待均已停止', 'error')
  }

  /** 重新进入课程：恢复可用状态并清空运行期记录 */
  reopenCourse(): void {
    this.state.closed = false
    this.clearAllTimers()
    this.loader.cancelAll()
    this.sessionSeq++
    this.state.clips = {}
    this.state.activeId = null
    this.state.queue = null
    this.state.logs = []
    this.log('欢迎回来，课程已重新载入')
  }

  /** 场景演示：自动快速连点三条（慢A → 慢B → 快C），用于验证竞态不变量 */
  runRaceDemo(): void {
    if (this.state.closed) return
    this.log('竞态演示：依次触发 早晨(1.8s) → 图书馆(3.2s) → 美味(0.4s)', 'queue')
    void this.play('word-morning')
    this.schedule(() => {
      if (this.state.closed) return
      void this.play('word-library')
    }, 180)
    this.schedule(() => {
      if (this.state.closed) return
      void this.play('word-delicious')
    }, 360)
  }

  /* ----------------------------- 内部流程 ----------------------------- */

  /** 开启一个新的播放会话：停旧声、把上一条播放中的样音置为暂停、设置活跃 id */
  private beginSession(id: string): number {
    const seq = ++this.sessionSeq
    this.stopTick()
    this.synth.stopAll()

    const prevId = this.state.activeId
    if (prevId && prevId !== id) {
      const prev = this.state.clips[prevId]
      // 上一条若正在响，切走后停在当前位置（按钮显示「播放」，进度保留）
      if (prev && prev.status === 'playing') prev.status = 'paused'
    }
    this.state.activeId = id
    this.synth.unlock() // 同步调用链内解锁 AudioContext
    return seq
  }

  /** 加载（如需）后启动虚拟时间轴；处理慢准备晚到与失败 */
  private async prepareAndStart(id: string, seq: number): Promise<void> {
    const def = getClipDef(id)
    const rt = this.runtime(id)

    if (!rt.prepared) {
      rt.status = 'loading'
      rt.error = null
      rt.attempts += 1
      const attempt = rt.attempts
      this.log(`准备「${def.title}」（假时间表 ${def.prepareMs}ms，第 ${attempt} 次尝试）`)
      try {
        await this.loader.prepare(def, attempt)
      } catch (err) {
        this.handleLoadFailure(id, seq, err as AudioLoadError)
        return
      }
      // 晚到的加载：课程已关，或用户已经切到别的会话 —— 只缓存就绪状态，绝不发声
      if (this.state.closed || seq !== this.sessionSeq) {
        rt.prepared = true
        if (rt.status === 'loading') rt.status = 'ready'
        this.log(`「${def.title}」晚到准备完成，但会话已切换，不播放`)
        return
      }
      rt.prepared = true
    }

    if (this.state.closed || seq !== this.sessionSeq) return

    // 从保留位置继续；若停在终点则从头开始
    let pos = rt.position
    if (rt.status === 'ended' || pos >= rt.duration - 1e-3) pos = 0
    this.runTransport(id, seq, pos)
  }

  private handleLoadFailure(id: string, seq: number, err: AudioLoadError): void {
    const rt = this.runtime(id)
    const def = getClipDef(id)
    if (this.state.closed || seq !== this.sessionSeq) {
      // 失败回来时用户早已切走：回到空闲，不弹错误、不触发队列
      if (rt.status === 'loading') rt.status = 'idle'
      this.log(`「${def.title}」加载失败，但会话已切换，忽略：${err.message}`)
      return
    }
    rt.status = 'error'
    rt.error = err.message
    this.log(`「${def.title}」读取失败：${err.message}`, 'error')

    // 若它是当前顺序队列的一段：标记失败，稍后自动跳到下一段（演练第 2 段即此路径）
    const q = this.state.queue
    if (q && q.active && q.ids[q.index] === id) {
      this.log(`队列第 ${q.index + 1} 段失败，${QUEUE_FAIL_ADVANCE_MS}ms 后自动继续下一段`, 'queue')
      this.schedule(() => {
        const cur = this.state.queue
        if (this.state.closed || !cur || !cur.active || cur.ids[cur.index] !== id) return
        void this.advanceQueue()
      }, QUEUE_FAIL_ADVANCE_MS)
    }
  }

  /** 启动 40ms 虚拟时钟；token 发声与高亮都在同一个 tick 内推进 */
  private runTransport(id: string, seq: number, startPos: number): void {
    const rt = this.runtime(id)
    const def = getClipDef(id)
    rt.position = clamp(startPos, 0, rt.duration)
    rt.tokenIndex = tokenIndexAt(def.tokens, rt.position)
    rt.nextToken = nextTokenIndexAt(def.tokens, rt.position)
    rt.status = 'playing'

    this.stopTick()
    this.lastTickAt = performance.now()
    this.log(`播放「${def.title}」`)
    this.tickTimer = setInterval(() => this.tick(id, seq), TICK_MS)
  }

  private tick(id: string, seq: number): void {
    if (seq !== this.sessionSeq) {
      this.stopTick()
      return
    }
    if (this.state.closed) {
      this.stopTick()
      return
    }
    const rt = this.runtime(id)
    const def = getClipDef(id)
    if (rt.status !== 'playing') {
      this.stopTick()
      return
    }

    const now = performance.now()
    const dt = Math.min(0.12, Math.max(0, (now - this.lastTickAt) / 1000))
    this.lastTickAt = now
    rt.position = Math.min(rt.duration, rt.position + dt)

    // 越过 token 起点就触发合成音（与高亮同源）
    while (rt.nextToken < def.tokens.length && def.tokens[rt.nextToken].start <= rt.position + 1e-6) {
      const token = def.tokens[rt.nextToken]
      this.synth.playToken(token)
      rt.nextToken += 1
    }
    rt.tokenIndex = tokenIndexAt(def.tokens, rt.position)

    if (rt.position >= rt.duration) {
      rt.position = rt.duration
      rt.tokenIndex = def.tokens.length - 1
      this.handleNaturalEnd(id)
    }
  }

  /** 一条样音自然走到终点（或在终点按继续）后的队列推进 */
  private handleNaturalEnd(id: string): void {
    this.stopTick()
    const rt = this.runtime(id)
    rt.status = 'ended'
    this.log(`「${getClipDef(id).title}」播放结束`)

    const q = this.state.queue
    if (q && q.active && q.ids[q.index] === id) {
      void this.advanceQueue()
    }
  }

  private async advanceQueue(): Promise<void> {
    const q = this.state.queue
    if (!q || !q.active) return
    const nextIndex = q.index + 1
    if (nextIndex >= q.ids.length) {
      q.active = false
      q.finished = true
      this.log(`队列「${q.label}」全部结束`, 'queue')
      return
    }
    q.index = nextIndex
    const nextId = q.ids[nextIndex]
    this.log(`队列转到第 ${nextIndex + 1}/${q.ids.length} 段：${getClipDef(nextId).title}`, 'queue')
    const seq = this.beginSession(nextId)
    await this.prepareAndStart(nextId, seq)
  }
}

/** 应用级单例（浏览器中所有页面 / 控件共享同一份状态与声音会话） */
export const audition = new AuditionManager()
