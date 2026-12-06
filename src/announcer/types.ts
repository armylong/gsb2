/**
 * 状态消息播报引擎的类型定义。
 *
 * 设计要点（与练习要求一一对应）：
 * - polite：普通提示/进度，进入 aria-live="polite" 区域，同一批次可合并；
 * - assertive：需要立即知道的错误，进入 role="alert" 区域，不等普通队列；
 * - 进度按 operationId + 文本去重，同一条不重复播报；
 * - 操作结束（terminal）后，属于该操作的旧进度一律丢弃；
 * - scope 不在当前可操作界面的消息暂缓，切回时再走完整判定。
 */

/** 消息所属界面：主页面 / 子面板 */
export type Scope = 'main' | 'panel';

/** 消息类别 */
export type MessageKind = 'info' | 'error' | 'progress';

/** 实际写入的无障碍状态区域 */
export type Region = 'polite' | 'assertive' | 'none';

/** 一条后台到达、需要决定如何播报的状态消息 */
export interface StatusMessage {
  /** 所属操作标识，用于进度去重与“完成后旧进度丢弃” */
  operationId: string;
  /** 操作的中文名，记录区里可读 */
  operationLabel: string;
  kind: MessageKind;
  text: string;
  scope: Scope;
  /**
   * 标记该操作到此终结（保存完成/读取完成/失败）。
   * terminal 消息本身仍正常播报，之后同操作的 progress 会被丢弃。
   */
  terminal?: boolean;
}

/** 一次真正写入状态区域的播报条目 */
export interface Announcement {
  id: number;
  region: Region;
  /** 实际放进区域里的整句文本（可能由多条合并而来） */
  text: string;
  scope: Scope;
  /** 合并了几条消息；1 表示未合并 */
  mergedCount: number;
  /** 组成这次播报的原始消息 */
  sources: StatusMessage[];
  at: Date;
}

/** 记录区里的一行：每条后台消息最终是怎么被处理的 */
export interface LogEntry {
  id: number;
  /** 后台消息到达时刻 */
  arrivedAt: Date;
  /** 实际处理时刻（暂缓消息会晚于到达时刻） */
  processedAt: Date;
  operationId: string;
  operationLabel: string;
  kind: MessageKind;
  scope: Scope;
  text: string;
  region: Region;
  disposition:
    | 'announced' // 直接播报
    | 'merged' // 与同批消息合并后播报
    | 'deduped' // 同操作重复进度，不重新播
    | 'stale' // 操作已结束后的旧进度，丢弃
    | 'deferred' // 界面不可操作，先暂缓
    | 'suppressed'; // 关闭暂缓时界面仍不匹配，继续不播
  /** 若被合并/暂缓，指向相关的播报或批次说明 */
  note: string;
  /** 暂缓后在界面切换时重新处理，会带上同一关联 id，便于在记录里串起来 */
  correlationId: number;
}

export type EngineEvent =
  | { type: 'announcement'; announcement: Announcement }
  | { type: 'log'; entry: LogEntry }
  | { type: 'scope'; scope: Scope };
