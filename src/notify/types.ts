/** 提示的种类:普通提示 / 等待中的操作 / 需要确认的错误 */
export type ToastKind = 'info' | 'success' | 'pending' | 'error'

export interface ToastActionContext {
  /** 该提示自己的取消信号,关掉这条提示只会取消它自己,不影响同组其他操作 */
  signal: AbortSignal
  /** 本次尝试的序号,配合 store.isCurrent(id, attempt) 识别并丢弃晚回的旧响应 */
  attempt: number
}

export interface ToastAction {
  label: string
  /** undo=撤销, retry=重试, confirm=确认类 */
  role: 'undo' | 'retry' | 'confirm'
  run: (ctx: ToastActionContext) => void | Promise<void>
}

export interface ToastOptions {
  kind?: ToastKind
  title: string
  body?: string
  /**
   * 普通提示的去重键:时间窗内同 key 的提示合并成一条并显示次数。
   * 不传则每次独立一条;两笔不同的操作不要使用同一个 key。
   */
  dedupeKey?: string
  /** 自动关闭时长(ms)。error 与 pending 默认不自动关闭 */
  duration?: number
  actions?: ToastAction[]
}

export interface Toast {
  id: string
  kind: ToastKind
  title: string
  body?: string
  dedupeKey?: string
  /** 合并次数 */
  count: number
  createdAt: number
  /** 最近一次合并/更新时间,用于去重时间窗判断 */
  bumpedAt: number
  /** 总时长,Infinity 表示不自动关闭 */
  duration: number
  /** 剩余时长,暂停/恢复都基于它 */
  remaining: number
  /** 悬停/聚焦/标签页隐藏导致的暂停 */
  paused: boolean
  /** 需要用户确认、常驻可见位置的错误 */
  pinned: boolean
  /** 有动作正在执行,防止重复触发 */
  busy: boolean
  /** 重试序号:晚回的旧响应凭它识别并丢弃 */
  attempt: number
  actions?: ToastAction[]
  /** 每条提示独立的控制器,关闭时只取消自己 */
  abort: AbortController
}

export interface ToastHandle {
  id: string
  /** 同一操作的状态流转:等待中 -> 完成/失败,在原提示上更新 */
  update: (patch: ToastPatch) => void
  dismiss: () => void
}

export interface ToastPatch {
  kind?: ToastKind
  title?: string
  body?: string
  duration?: number
  actions?: ToastAction[]
}
