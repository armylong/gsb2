/**
 * 类型定义：本地培训讲义引用目录
 *
 * 位置全部以「逻辑输入流」的字节偏移为准（UTF-8 字节，不是字符/码元），
 * 这样任意字节切分后位置保持等价。
 */

/** 一条记录/标记在原始输入中的位置 */
export interface BytePos {
  /** 所属输入流 id（同一份索引可以被拆成多个流依次喂入） */
  stream: string;
  /** 流内行号，从 1 开始 */
  line: number;
  /** 记录起始字节相对整个逻辑输入起点的偏移（含所有之前流的字节） */
  byteOffset: number;
  /** 记录占用的字节数（含行终止符之前的全部字节） */
  byteLength: number;
  /** 流内字节偏移（不含之前流的字节） */
  streamByteOffset: number;
}

/** 章节或条目的唯一目标键：`<docId>#<kind>:<name>` */
export type TargetKey = string;

export type TargetKind = 'chapter' | 'entry';

export interface Target {
  key: TargetKey;
  docId: string;
  kind: TargetKind;
  name: string;
  /** 生效范围；空数组表示不限范围 */
  scopes: string[];
  /** 正式页号，晚到则为 null */
  page: number | null;
  /** 定义位置（重定义时第一条为准，后续报 duplicate 错误） */
  definedAt: BytePos;
}

export type RefStatus =
  | 'resolved'
  /** 目标暂未收到，等待后续输入 */
  | 'pending'
  /** 沿重定向边走回已访问节点 */
  | 'cycle'
  /** 目标确实不存在（输入结束仍无法解析，或重定向链末端缺失） */
  | 'missing';

export interface RedirectEdge {
  from: TargetKey;
  to: TargetKey;
  /** to 是否在边建立时已存在（false => 悬空重定向） */
  toExists: boolean;
  at: BytePos;
}

/** 重定向链游走结果 */
export type ChainWalk =
  | { kind: 'terminal'; terminal: TargetKey; hops: TargetKey[] }
  | { kind: 'cycle'; cycle: TargetKey[]; hops: TargetKey[] }
  | { kind: 'broken'; missingHop: TargetKey; hops: TargetKey[] };

/** 已确认/终态引用的视图（流式下发，引擎自身不保留正文） */
export interface RefView {
  id: number;
  /** 引用写法的原文，例如 `d2#entry:X` 或 `本地名` */
  rawName: string;
  /** 首次绑定时确定的唯一目标；pending 时为 null */
  targetKey: TargetKey | null;
  status: RefStatus;
  /** 引用所在讲义 */
  docId: string | null;
  pos: BytePos;
  /** 重定向链（含 targetKey 本身起算的每一跳）；无重定向时只含 targetKey */
  chain: TargetKey[];
  /** 环（status === 'cycle' 时给出） */
  cycle?: TargetKey[];
  /** 缺失原因（status === 'missing' 时给出） */
  reason?: string;
  /** 显式重定向发生在引用绑定之后时，原去向单独保留在这里 */
  originalTargetKey?: TargetKey;
}

/** 引擎对外事件 */
export type EngineEvent =
  | { type: 'doc-opened'; docId: string; at: BytePos }
  | { type: 'target-defined'; target: Target }
  | { type: 'page-updated'; key: TargetKey; page: number; at: BytePos }
  | { type: 'alias-added'; alias: string; targetKey: TargetKey; isPublic: boolean; docId: string | null; at: BytePos }
  | { type: 'redirect-added'; edge: RedirectEdge; originalTargetPreserved: boolean }
  | { type: 'ref-emitted'; ref: RefView }
  | { type: 'ref-updated'; ref: RefView }
  | { type: 'incomplete'; bytes: Uint8Array; text: string; pos: BytePos }
  | {
      type: 'parse-error';
      message: string;
      at: BytePos;
    };

export interface Snapshot {
  targets: Map<TargetKey, Target>;
  /** 每个讲义内的本地别名：docId -> alias -> targetKey */
  localAliases: Map<string, Map<string, TargetKey>>;
  /** 晚到也可能出现的公共别名 */
  publicAliases: Map<string, TargetKey>;
  redirects: Map<TargetKey, RedirectEdge>;
  /** 输入结束时仍未决的引用 */
  unresolved: RefView[];
  /** 已下发引用的计数（正文不保留） */
  refCount: number;
  /** 目标总数（冗余字段，便于断言与统计） */
  targetCount: number;
}

export interface MemoryStats {
  /** 结果图占用的估算字节数（目标、别名、重定向边——调用方本来就要保存的结果） */
  resultGraphBytes: number;
  /** 结果之外的额外工作内存：未决引用 + 当前行缓冲等，要求 < 32MB */
  workingBytes: number;
  pendingCount: number;
  targetCount: number;
  aliasCount: number;
  redirectCount: number;
}
