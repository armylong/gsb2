/** 两种可等待下一个键的重音 */
export type AccentId = 'acute' | 'tilde';

/** 一个实体键位在默认 / 换挡下分别输出什么 */
export interface KeyOutput {
  kind: 'char' | 'dead' | 'space';
  /** char 时为普通字符；dead 时为重音 id；space 时为单个空格 */
  value: string;
}

export interface KeyDef {
  /** 布局内唯一 id，同时用于屏幕键按钮 */
  id: string;
  /** 对应的实体键盘 code（KeyboardEvent.code），没有则只能鼠标点 */
  code?: string;
  /** 键面标签 */
  label: string;
  /** 宽度，以普通键 1 为单位 */
  width?: number;
  base: KeyOutput;
  shift: KeyOutput;
}

export interface KeyboardRow {
  keys: KeyDef[];
}

export interface ComposeTable {
  /** 重音 + 空格 -> 单独符号 */
  standalone: string;
  /** 重音 + 字母 -> 组合字符 */
  letters: Record<string, string>;
}

export interface LayoutDef {
  id: string;
  name: string;
  description: string;
  /** 重音元数据：名称、未落地时显示的原符号 */
  accents: Record<AccentId, { name: string; symbol: string }>;
  rows: KeyboardRow[];
  compose: Record<AccentId, ComposeTable>;
}

/** 进入回放/日志的按键事件：记录实体键 code，不绑定布局，才能跨布局重放 */
export type ReplayEvent =
  | { seq: number; type: 'key'; code: string; shifted: boolean; at: number }
  | { seq: number; type: 'backspace'; at: number };

/** 等待中的重音 */
export interface PendingAccent {
  accent: AccentId;
  /** 触发它的键位与换挡状态，回放详情里要显示“等待中的键” */
  keyId: string;
  shifted: boolean;
  /** 该重音当前显示的原符号（例如 ´） */
  symbol: string;
}

export interface LabDoc {
  text: string;
  anchor: number;
  focus: number;
}

export type EngineNoticeType =
  | 'compose'
  | 'standalone'
  | 'no-combo'
  | 'dead-wait'
  | 'backspace-cancel'
  | 'backspace'
  | 'char'
  | 'undo'
  | 'redo'
  | 'layout-switch'
  | 'external'
  | 'reset';

export interface EngineNotice {
  type: EngineNoticeType;
  /** 给记录面板看的中文说明 */
  message: string;
  /** 这次动作是否属于可回放的按键序列 */
  replayable: boolean;
  /** 组合失败等场景下，实际落地的两个原符号 */
  emitted?: string;
  /** 对应的实体键事件（可回放动作才有） */
  event?: ReplayEvent | null;
}

export type EngineAction =
  | { type: 'key'; keyId: string; shifted: boolean; event?: ReplayEvent }
  | { type: 'backspace'; event?: ReplayEvent }
  | { type: 'selection'; anchor: number; focus: number }
  | { type: 'undo' }
  | { type: 'redo' }
  | {
      type: 'external';
      text: string;
      anchor: number;
      focus: number;
      message: string;
    }
  | { type: 'switch-layout'; layoutId: string; flush: 'standalone' | 'discard' | null }
  | { type: 'reset' };

/** 一帧历史：文字、选区和等待中的重音一起存档，撤销时整体带回 */
export interface HistoryFrame {
  doc: LabDoc;
  pending: PendingAccent | null;
}

export interface LabState {
  layoutId: string;
  doc: LabDoc;
  pending: PendingAccent | null;
  past: HistoryFrame[];
  future: HistoryFrame[];
  /** 每次产生新记录时 +1，供外部副作用抓取最新一条日志 */
  logSeq: number;
  notice: EngineNotice | null;
}
