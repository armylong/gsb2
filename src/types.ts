/**
 * 全局类型定义：命令、出处、最近执行、时序日志与各页面的交互状态。
 */

export type ThemeMode = 'light' | 'dark';

/** 面板里的分组。recent 仅在输入为空时出现；other-page 是搜索时跨页命中的不可用命令。 */
export type GroupId = 'recent' | 'common' | 'page' | 'other-page' | 'directory';

export type SourceKind = 'common' | 'page' | 'directory';

/** 命令出处：明确回答「这条命令从哪来」。 */
export interface CommandSource {
  kind: SourceKind;
  /** kind === 'page' 时所属的文档页 id */
  pageId?: string;
  /** 行内徽标文案，如「本站常用」「当前页 · 设备管理」「目录 · 匠造社区目录」 */
  label: string;
  /** 目录来源的具体目录名 */
  catalog?: string;
}

/** 命令动作描述符，真正的执行逻辑集中在 src/actions.ts。 */
export interface CommandAction {
  type: string;
  [key: string]: unknown;
}

export interface Command {
  id: string;
  title: string;
  /** 别称 / 别名，例如 palette、cmd+k、巡检 */
  aliases: string[];
  /** 额外检索关键词 */
  keywords: string[];
  description: string;
  source: CommandSource;
  action: CommandAction;
  /** 行首图标（emoji，零依赖） */
  icon: string;
  /** 页面级命令所属页面；存在时仅在该页可执行 */
  pageId?: string;
  /** 执行后面板保持打开（演示 / 开关类命令） */
  keepOpen?: boolean;
  /** 行尾补充提示 */
  hint?: string;
}

/** 最近执行记录（持久化到 localStorage，换页 / 刷新后仍可看懂）。 */
export interface RecentEntry {
  commandId: string;
  title: string;
  icon: string;
  sourceLabel: string;
  sourceKind: SourceKind;
  /** 页面级命令的原属页面 */
  pageId?: string;
  pageTitle?: string;
  /** 最近一次执行的回执摘要 */
  summary: string;
  at: number;
}

export type ToastKind = 'success' | 'info' | 'warn' | 'error';

export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  detail?: string;
}

export type TraceTone = 'info' | 'ok' | 'warn' | 'stale' | 'error' | 'demo';

/** 面板底部「时序日志」里的一条事件，用来把竞态防护过程 visible 化。 */
export interface TraceEvent {
  id: number;
  at: number;
  phase: string;
  message: string;
  tone: TraceTone;
}

export type EquipmentStatus = 'available' | 'maintenance' | 'retired';
export type EquipmentFilter = 'all' | EquipmentStatus;

export interface Device {
  id: string;
  name: string;
  category: string;
  location: string;
  status: EquipmentStatus;
  lastCheck: string;
}

export interface InspectionLog {
  id: number;
  at: number;
  text: string;
  tone: TraceTone;
}

export interface AppState {
  theme: ThemeMode;
  sidebarCollapsed: boolean;
  mobileNavOpen: boolean;
  helpOpen: boolean;
  paletteOpen: boolean;
  paletteQuery: string;
  traceOpen: boolean;
  /** 内置故障开关：打开后模拟目录全部失败 */
  directoryFault: boolean;
  /** 重试目录的自增 nonce */
  retryNonce: number;
  toasts: Toast[];
  recent: RecentEntry[];
  trace: TraceEvent[];
  home: {
    scheduleRead: Record<string, boolean>;
  };
  equipment: {
    filter: EquipmentFilter;
    checks: Record<string, boolean>;
    inspecting: boolean;
    progress: number;
    log: InspectionLog[];
    lastRunAt?: number;
  };
}
