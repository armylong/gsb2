/** 加载质量档位：低清样片 / 高清原图 */
export type Quality = 'low' | 'high';

/** 加载上下文：网格里的卡片、详情大图、详情背后的预取 */
export type LoadContext = 'grid' | 'detail' | 'prefetch';

export type Priority = 0 | 1 | 2;

export type LoadPhase =
  | 'idle'
  | 'queued'
  | 'loading'
  | 'loaded'
  | 'error'
  | 'cancelled';

/** 卡片某一档资源（低清 / 高清）的实时状态 */
export interface ImageSlotState {
  phase: LoadPhase;
  /** 排队时给出预计前面还有几个请求 */
  queueAhead: number;
  /** 排队 / 加载原因，直接展示在界面上 */
  reason: string;
  /** 失败时的错误信息（包含模拟的 HTTP 状态） */
  error: string | null;
  /** 实际发起的请求 id，用于判断回包是否属于当前这一轮 */
  requestId: number | null;
  /** 缓存命中时标记，配合“复用样片”演示 */
  fromCache: boolean;
}

export const IDLE_SLOT: ImageSlotState = {
  phase: 'idle',
  queueAhead: 0,
  reason: '尚未进入加载范围',
  error: null,
  requestId: null,
  fromCache: false,
};

export type LoadEventType =
  | 'request'
  | 'start'
  | 'queued'
  | 'complete'
  | 'error'
  | 'retry'
  | 'cache-hit'
  | 'cancel-queue'
  | 'cancel-inflight'
  | 'stale'
  | 'info';

/** 事件流里的每一条记录，“为什么保留 / 排队 / 取消”都从这里看 */
export interface LoadEvent {
  id: number;
  time: number;
  type: LoadEventType;
  cardId: string;
  quality: Quality;
  context: LoadContext;
  message: string;
  requestId: number | null;
}

export interface RetryOptions {
  context: LoadContext;
  reason: string;
}

export interface AcquireOptions {
  cardId: string;
  batchId: string;
  quality: Quality;
  context: LoadContext;
  reason: string;
  /** 持有者标识：网格用 cardId，详情用 detail:cardId，预取用 prefetch:cardId */
  holder: string;
}

export interface LoadStats {
  queued: number;
  inflight: number;
  cached: number;
  errors: number;
  completed: number;
  cancelled: number;
  staleDropped: number;
}

export interface ScenarioProfile {
  id: string;
  label: string;
  description: string;
}

/** 某张卡片在某个批次下的资源目录 */
export interface CardCatalog {
  /** 客户端清单当前引用的资源名；刷新目录前，改名条目仍指向已失效的旧名 */
  resourceNames: Record<Quality, string>;
  /** 服务端实际存在的资源名（改名条目这里是 v2 新名） */
  availableNames: Record<Quality, string>;
  /** 改名场景：卡片编号不变，资源名变成了什么 */
  renamedFrom?: Record<Quality, string>;
  /** 前 N 次请求失败，第 N+1 次恢复（模拟先失败后恢复） */
  failFirstTimes?: number;
  /** 回得非常慢的条目 */
  verySlow?: boolean;
}

export interface PhotoCard {
  id: string;
  indexInGroup: number;
  title: string;
  width: number;
  height: number;
  /** 特殊行为标记，用于界面徽标 */
  traits: Array<'fail-recover' | 'very-slow' | 'renamed'>;
}

export interface PhotoGroup {
  id: string;
  label: string;
  cards: PhotoCard[];
}
