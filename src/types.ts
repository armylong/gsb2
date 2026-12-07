/** 一份草稿：saved 是已保存版本，刷新后恢复的就是它 */
export interface DraftDoc {
  id: string
  title: string
  saved: string
  updatedAt: number
}

/** 编辑区离开时的视口快照，用来“留下”后还原选区与滚动 */
export interface ViewSnapshot {
  scrollTop: number
  windowScrollY: number
  selectionStart: number
  selectionEnd: number
}

export type NavKind = 'push' | 'pop'

/** popSpy 记录的一次浏览器前进/后退（结构与 popSpy.PopInfo 对齐，这里避免反向依赖） */
export interface PopInfo {
  kind: 'pop'
  /** 目标历史位置（pop 后 history.state.position） */
  position: number
  /** 本次 pop 的前进/后退步数（负为后退，正为前进） */
  delta: number
  fullPath: string
}

/** 一次被拦下的离开意图 */
export interface PendingNav {
  /** 每次产生/改目标都换新 token，用于日志核对与迟到结果识别 */
  token: number
  /**
   * 当前在途保存的对账令牌。改向时意图 token 会换，但在途保存不取消，
   * 所以保存令牌保持不变，结果回来按它对账，避免误判为“已改向”而不落实离开。
   */
  saveToken: number | null
  kind: NavKind
  /** push 类导航的目标完整路径 */
  fullPath: string
  /** pop 类导航的前进/后退步数（router.go 的入参，落实时按位置差现算） */
  delta: number
  /** pop 类导航的原始探针信息，落实离开前放回 popSpy，保证二次 beforeEach 仍认得这是 pop */
  popInfo: PopInfo | null
  /** 入口来源：目录链接、面包屑、浏览器前进/后退等 */
  source: string
  label: string
  /** 拦截瞬间编辑器的视口快照，点“留下”时还原 */
  view: ViewSnapshot
}

export type GuardStatus = 'idle' | 'asking' | 'saving' | 'saveFailed'

export interface LogEntry {
  id: number
  time: string
  text: string
  tone: 'info' | 'ok' | 'warn' | 'error'
}
