/**
 * 试听领域模型与状态类型。
 * 所有时间单位均为秒（s），内部计时与界面展示共用同一条虚拟时间轴，
 * 因此「标亮词句」与「实际发声」永远来自同一个位置。
 */

/** 单条样音的运行状态机 */
export type ClipStatus =
  | 'idle' // 尚未加载
  | 'loading' // 假时间表模拟准备中（解码 / 网络）
  | 'ready' // 已准备好但当前没有在播（例如切走后晚到的加载）
  | 'playing'
  | 'paused'
  | 'error' // 样音读不出
  | 'ended' // 自然播放结束

/** 一个可高亮的词句片段（词语页是单字，例句页是词/短语块） */
export interface Token {
  /** 显示文本，如「苹果」中的「苹」或例句中的「六点半」 */
  text: string
  /** 在整条样音时间轴上的起点（秒） */
  start: number
  /** 建议时长（秒），同时决定合成音长 */
  duration: number
  /** 程序合成用的基频（Hz） */
  pitch: number
}

/** 一条可试听的样音定义：词语读音 或 例句中的一段 */
export interface ClipDef {
  id: string
  kind: 'word' | 'segment'
  /** 所属页面，用于全局播放条跳转 */
  source: 'words' | 'sentences' | 'drill'
  /** 列表 / 播放条上的短标题，如「词语 · 苹果」 */
  title: string
  /** 无障碍名称中用于指代的完整词句，如「词语「苹果」的读音」 */
  ariaName: string
  /** 完整文本（用于说明区与日志） */
  text: string
  /** 词语的拼音（仅词语页展示） */
  pinyin?: string
  /** 词语释义 / 讲解（仅词语页展开说明用） */
  note?: string
  /** 例句所属组名（仅段落用） */
  groupTitle?: string
  /** 时间轴上的高亮单元 */
  tokens: Token[]
  /** 假准备耗时（毫秒），模拟有的声音准备得慢 */
  prepareMs: number
  /** 恒失败：这个样音读不出（模拟损坏 / 缺失） */
  fail?: boolean
  /** 仅第一次加载尝试失败，重试可恢复（演练第二段用） */
  failFirstAttempt?: boolean
  /** 失败时展示的错误信息 */
  failMessage?: string
}

/** 顺序播放队列（例句「从头依次放」与本地演练共用） */
export interface QueueState {
  label: string
  ids: string[]
  /** 当前播放到的下标 */
  index: number
  /** 队列意图是否仍有效（用户可暂停 / 跳转 / 退出） */
  active: boolean
  /** 三段是否已全部走完（含失败跳过） */
  finished: boolean
}

/** 每条样音在运行期的响应式状态 */
export interface ClipRuntime {
  id: string
  status: ClipStatus
  /** 当前虚拟时间位置（秒） */
  position: number
  duration: number
  /** 当前应标亮的 token 下标 */
  tokenIndex: number
  /** 下一个尚未触发发声的 token 下标 */
  nextToken: number
  /** 准备是否已完成（可直接开播） */
  prepared: boolean
  /** 累计加载尝试次数 */
  attempts: number
  /** 最近一次错误信息 */
  error: string | null
}

export interface LogEntry {
  id: number
  at: number
  message: string
  kind: 'info' | 'play' | 'error' | 'queue'
}

/** 合成后端接口：浏览器用 WebAudio 实现，测试用假实现记录发声 */
export interface SynthBackend {
  /** 必须在用户手势调用链中调用一次以解锁 AudioContext */
  unlock(): void
  /** 在当前虚拟位置触发一个 token 的小样音 */
  playToken(token: Token): void
  /** 立即止住所有正在响的声音（暂停 / 切换 / 拖动 / 关闭） */
  stopAll(): void
}
