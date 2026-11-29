/** 讲词版本：儿童版 / 普通版 */
export type Audience = 'child' | 'normal';

/** 一段讲词（按受众区分） */
export interface SpeechText {
  text: string;
  updatedAt: number;
}

/** 停靠点（点位）。公共讲词挂在停靠点上 */
export interface Stop {
  id: string;
  /** 停靠点编号，如 S01 */
  code: string;
  title: string;
  /** 公共（默认）讲词，两条线路默认都读这里 */
  speech: {
    normal?: SpeechText;
    child?: SpeechText;
  };
}

/** 某条线路对某个停靠点的线路独有覆盖；缺字段即回退公共讲词 */
export interface RouteOverride {
  stopId: string;
  speech: {
    normal?: SpeechText;
    child?: SpeechText;
  };
}

/** 游览线路 */
export interface Route {
  id: string;
  name: string;
  description: string;
  /** 停靠顺序：存停靠点编号（code），改顺序时可能指向不存在的点位 */
  stopCodes: string[];
  overrides: RouteOverride[];
}

/** 全局设定 */
export interface Settings {
  /** 儿童版缺失时的回退策略 */
  childFallback: 'normal' | 'mark-missing';
}

/** 修改记录（公共与线路独有共用一张流水） */
export interface HistoryEntry {
  id: string;
  at: number;
  routeId: string | null; // null = 公共讲词
  stopId: string;
  audience: Audience;
  action: 'edit' | 'restore';
  scope: 'public' | 'route';
  /** 改动前的文本（恢复/再编辑时可追溯独立版本） */
  prevText: string | null;
  nextText: string | null;
  note: string;
}

/** 整份可持久化 / 导入导出的草稿状态 */
export interface AppState {
  version: 1;
  stops: Stop[];
  routes: Route[];
  settings: Settings;
  history: HistoryEntry[];
  sharedNote: string;
}

/** 讲词解析结果：显式说明屏幕上实际显示的是哪一份内容 */
export interface ResolvedSpeech {
  requested: Audience;
  audience: Audience | null;
  text: string;
  /** 内容来源层级 */
  source: 'route' | 'public' | 'missing';
  /** 是否因儿童版缺失而回退 */
  fellBack: boolean;
  updatedAt: number | null;
}

export type ModalKind =
  | { kind: 'simulator'; stopId?: string; routeId?: string }
  | { kind: 'order'; routeId: string }
  | { kind: 'settings' }
  | { kind: 'import' }
  | { kind: 'history' }
  | null;
