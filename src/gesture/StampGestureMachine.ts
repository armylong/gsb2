/**
 * StampGestureMachine —— 一颗按钮「单击盖章 / 长按选章」的手势仲裁状态机。
 *
 * 设计要点（对应练习里踩过的坑）：
 * 1. 触屏 / 鼠标 / 触控笔全部走 Pointer Events，同一套规则；
 * 2. 长按达到阈值才打开选择；阈值之前移动超过 slop 即判定为滚动/拖拽，
 *    清掉定时器并中止，浏览器原生滚动不受任何阻挡（不 preventDefault、
 *    不设置 touch-action: none）；
 * 3. 长按一旦触发，本次手势结尾的兼容 click 必须被吞掉（ClickGuard），
 *    否则手机上会「长按开选择」和「click 盖章」两件事都发生；
 * 4. pointercancel（浏览器接管滚动、手指被取消）、window blur、
 *    visibilitychange 都会收口当前会话，保证最终落下的章与日志一一对应；
 * 5. 每次手势有递增 gestureId，日志和印章都带它，方便对账。
 *
 * 该类不依赖 Vue / DOM 事件类型，入参是结构化的指针样本，便于单测。
 */

export interface PointerSample {
  pointerId: number
  /** 'mouse' | 'pen' | 'touch' */
  pointerType: string
  /** 鼠标按键：0 = 主键；触摸/笔恒为 0 */
  button: number
  x: number
  y: number
}

export interface GestureSession {
  id: number
  pointerId: number
  pointerType: string
  startX: number
  startY: number
  startedAt: number
  /** 长按阈值是否已经达到（选择已打开） */
  longPressFired: boolean
}

export type CancelReason = 'cancel-outside' | 'pointer-cancel' | 'blur'
export type AbortReason = 'abort-move' | 'pointer-cancel' | 'blur'

export interface GestureHooks {
  /** 本页设置的长按时长（ms），每次按下时读取，便于运行中改边界 */
  longPressMs: () => number
  /** 判定滚动/漂移的位移容差（px） */
  moveSlop?: () => number
  /** 命中检测：坐标落在哪个章名选项上，返回 sealId */
  hitOption: (x: number, y: number) => string | null
  /** 松手点是否属于「保持选择面板」的区域（按钮 + 面板的并集附近） */
  isWithinKeepRegion: (x: number, y: number) => boolean
  /** 指针按下，会话建立 */
  onPressStart?: (s: GestureSession) => void
  /** 达到长按阈值，选择出现 */
  onLongPress?: (s: GestureSession) => void
  /** 长按后拖动，高亮跟随 */
  onHighlight?: (sealId: string | null, s: GestureSession) => void
  /** 当前手势内拖到某个章名上松手 → 选中 */
  onPick?: (sealId: string, s: GestureSession) => void
  /** 长按后在保持区域内松手（没命中选项）→ 面板留着，可再点 */
  onMenuStay?: (s: GestureSession) => void
  /** 选择面板关闭且没有产生选择 */
  onCancel?: (reason: CancelReason, s: GestureSession) => void
  /** 长按触发之前手势就被中止（滚动/取消/失焦），不会有任何章 */
  onAbort?: (reason: AbortReason, s: GestureSession) => void
  /** 普通短按松手，等待随后的 click 执行盖章 */
  onTapRelease?: (s: GestureSession) => void
}

export type MachinePhase = 'idle' | 'holding' | 'menu'

/**
 * 尾随 click 抑制器：一次「被消费的指针手势」结束后，
 * 下一个落在时间窗内的 click 应当被捕获阶段吞掉。
 * 纯逻辑，DOM 接线在组件里。
 */
export class ClickGuard {
  private armedAt = 0
  private ttlMs: number
  private context: number | null = null
  constructor(private now: () => number = () => Date.now(), ttlMs = 700) {
    this.ttlMs = ttlMs
  }
  /** 一次被消费的指针手势结束后武装；context 通常是 gestureId */
  arm(context: number | null = null): void {
    this.armedAt = this.now()
    this.context = context
  }
  /** 捕获到 click 时调用：若处于抑制窗内，返回手势上下文（非 null），调用方应吞掉该 click */
  consume(): number | null {
    if (this.armedAt === 0) return null
    if (this.now() - this.armedAt > this.ttlMs) {
      this.armedAt = 0
      this.context = null
      return null
    }
    this.armedAt = 0
    const ctx = this.context
    this.context = null
    return ctx
  }
  get armed(): boolean {
    return this.armedAt !== 0
  }
  reset(): void {
    this.armedAt = 0
    this.context = null
  }
}

let sessionSeq = 0

export class StampGestureMachine {
  phase: MachinePhase = 'idle'
  session: GestureSession | null = null
  readonly guard = new ClickGuard()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private hooks: GestureHooks) {}

  /** 组件在主按钮的 pointerdown 上调用 */
  down(e: PointerSample): void {
    // 已有会话时，忽略第二根手指 / 重叠按下，保证一个按钮同一时刻只有一个手势
    if (this.phase !== 'idle' || this.session) return
    // 只响应主键（鼠标右键 / 中键不触发）
    if (e.button !== 0) return

    const s: GestureSession = {
      id: ++sessionSeq,
      pointerId: e.pointerId,
      pointerType: e.pointerType || 'mouse',
      startX: e.x,
      startY: e.y,
      startedAt: Date.now(),
      longPressFired: false,
    }
    this.session = s
    this.phase = 'holding'
    this.hooks.onPressStart?.(s)

    const ms = Math.max(120, this.hooks.longPressMs())
    this.timer = setTimeout(() => this.fireLongPress(), ms)
  }

  /** 组件在 window 的 pointermove 上转发；机器自行按 pointerId 过滤 */
  move(e: PointerSample): void {
    const s = this.session
    if (!s || this.phase === 'idle' || e.pointerId !== s.pointerId) return

    if (this.phase === 'holding') {
      const slop = this.hooks.moveSlop?.() ?? 12
      const dist = Math.hypot(e.x - s.startX, e.y - s.startY)
      if (dist > slop) {
        // 位移超出容差：用户在滚动 / 拖拽离开。取消长按计时，
        // 不阻止默认行为，浏览器的滚动接管照常进行。
        this.abort('abort-move', s)
      }
      return
    }

    if (this.phase === 'menu') {
      const sealId = this.hooks.hitOption(e.x, e.y)
      this.hooks.onHighlight?.(sealId, s)
    }
  }

  /** 组件在 window 的 pointerup 上转发 */
  up(e: PointerSample): void {
    const s = this.session
    if (!s || e.pointerId !== s.pointerId) return

    if (this.phase === 'holding') {
      // 阈值内松手 = 短按。这里不直接盖章，交给原生 click
      // （键盘 Enter/Space 也走同一条 click 路径，规则天然统一）。
      this.clearTimer()
      this.finish()
      this.hooks.onTapRelease?.(s)
      return
    }

    if (this.phase === 'menu') {
      // 长按已触发：无论松手在哪里，都先武装 click 抑制，
      // 确保这次手势尾巴上的兼容 click 不会再盖一次章 / 重复选章。
      this.guard.arm(s.id)
      const sealId = this.hooks.hitOption(e.x, e.y)
      if (sealId) {
        this.finish()
        this.hooks.onPick?.(sealId, s)
        return
      }
      if (this.hooks.isWithinKeepRegion(e.x, e.y)) {
        this.finish()
        this.hooks.onMenuStay?.(s)
        return
      }
      this.finish()
      this.hooks.onCancel?.('cancel-outside', s)
    }
  }

  /** pointercancel：浏览器要接管手势（典型：滚动开始）或这一指被系统取消 */
  cancel(e?: Partial<PointerSample>): void {
    const s = this.session
    if (!s) return
    if (e && typeof e.pointerId === 'number' && e.pointerId !== s.pointerId) return
    const wasMenu = this.phase === 'menu' || s.longPressFired
    this.clearTimer()
    // 注意：pointercancel 后浏览器不会补发该指针的兼容 click，这里不武装
    // ClickGuard —— 否则短时间内的下一次「新点击」会被误吞（连续操作场景）。
    this.finish()
    if (wasMenu) this.hooks.onCancel?.('pointer-cancel', s)
    else this.hooks.onAbort?.('pointer-cancel', s)
  }

  /** 窗口失焦 / 页面隐藏：收口未完成的手势，避免状态悬空 */
  blur(): void {
    const s = this.session
    if (!s) return
    const wasMenu = this.phase === 'menu'
    this.clearTimer()
    // 失焦后的原指针事件由浏览器取消，不抑制后续新手势的 click。
    this.finish()
    if (wasMenu) this.hooks.onCancel?.('blur', s)
    else this.hooks.onAbort?.('blur', s)
  }

  /** 组件卸载时调用 */
  dispose(): void {
    this.clearTimer()
    this.guard.reset()
    this.finish()
  }

  private fireLongPress(): void {
    const s = this.session
    if (!s || this.phase !== 'holding') return
    this.timer = null
    s.longPressFired = true
    this.phase = 'menu'
    this.hooks.onLongPress?.(s)
    // 打开瞬间把高亮放到当前章名（若触点恰好落在选项上则跟随命中）
    this.hooks.onHighlight?.(this.hooks.hitOption(s.startX, s.startY), s)
  }

  private abort(reason: AbortReason, s: GestureSession): void {
    this.clearTimer()
    // 滚动/漂移中止只取消长按计时；原生 click 语义交给浏览器
    // （触屏滚动后不会有 click；鼠标小幅拖动后松手的 click 属于正常点击）。
    this.finish()
    this.hooks.onAbort?.(reason, s)
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private finish(): void {
    this.phase = 'idle'
    this.session = null
    this.timer = null
  }
}
