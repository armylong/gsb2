// 全局领域类型:稿件槽位、页面造图、模拟传送任务与审计记录

export type SlotKind = 'cover' | 'figure' | 'credit'

export interface SlotDef {
  kind: SlotKind
  label: string
  max: number
  accept: 'image' | 'text'
  hint: string
}

/** 失败注入方式 */
export type FailureMode =
  | 'none' // 全程顺利
  | 'chunk' // 在指定分片传送时失败(可只重传该分片)
  | 'ackLost' // 文件已收到,最后回执丢失
  | 'ackLostGone' // 回执丢失且服务端也没存住(对账时查无此文件)

/** 任务状态机 */
export type TaskStatus =
  | 'waiting' // 等待并发名额
  | 'uploading' // 进行中
  | 'failed' // 失败,可重试
  | 'uncertain' // 回执丢失,等待先对账再决定
  | 'confirmed' // 已确认
  | 'cancelled' // 已取消

export interface SimConfig {
  /** 每个分片的模拟耗时 ms */
  chunkMs: number
  mode: FailureMode
  /** mode=chunk 时,在第几片(0 起)失败;失败只发生一次 */
  failChunk: number
  totalChunks: number
}

/** 页面造出来的“图”或说明文字,内容指纹用于核对实际内容 */
export interface ContentBlob {
  id: string
  kind: 'image' | 'text'
  /** 图片为 dataURL,文字为纯文本 */
  payload: string
  fileName: string
  caption: string
  /** 由 payload 算出的内容指纹,同名文件靠它区分 */
  contentHash: string
  size: number
  createdAt: number
}

/** 一笔附件 = 一份具体内容 + 所在稿件/槽位 */
export interface Attachment {
  id: string
  manuscriptId: string
  slot: SlotKind
  content: ContentBlob
  taskId: string
  createdAt: number
}

/** 槽位中的一个位置;entryId 不变,替换只换 attachmentId */
export interface SlotEntry {
  entryId: string
  slot: SlotKind
  position: number
  attachmentId: string | null
}

/** 一次模拟传送任务 */
export interface UploadTask {
  id: string
  manuscriptId: string
  attachmentId: string
  /** 启动时拍下的模拟参数快照,运行中调面板不会影响在途任务 */
  config: SimConfig
  status: TaskStatus
  /** 0..totalChunks,已被服务端确认收到的分片数 */
  sentChunks: number
  totalChunks: number
  lastError: string
  /** 启动该任务的操作序号,旧结果回来时靠它判定是否已经过时 */
  opId: number
  /** 任务已与槽位脱钩(槽位被删/被替换),结果只进审计记录 */
  detached: boolean
  /** 被重试产生的新任务顶替,仅作历史留存 */
  superseded: boolean
  /** 确认成功后服务端返回的存储编号 */
  serverFileId?: string
  /** 对账判定服务端确实没收到,重试需从第 0 片开始 */
  serverMissing?: boolean
  /** 本任务首次执行时是否注入分片失败(重试不再注入) */
  injectChunkFailure: boolean
  updatedAt: number
}

export interface Manuscript {
  id: string
  title: string
  entries: SlotEntry[]
}

export interface AuditEvent {
  id: number
  time: number
  manuscriptId: string
  attachmentId: string | null
  taskId: string | null
  opId: number
  level: 'info' | 'warn' | 'error' | 'success'
  message: string
}
