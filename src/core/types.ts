/**
 * 领域模型：练习页配置、验收步骤、执行记录。
 * 所有结构都可 JSON 序列化，方便导出交接。
 */

export type LandmarkRole =
  | 'banner'
  | 'navigation'
  | 'main'
  | 'complementary'
  | 'contentinfo'
  | 'group';

export type ControlType =
  | 'button'
  | 'link'
  | 'textbox'
  | 'checkbox'
  | 'radio'
  | 'tab';

export type KeyAction =
  | 'Tab'
  | 'Shift+Tab'
  | 'Enter'
  | 'Space'
  | 'Escape'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'F6'
  | 'Shift+F6';

export const KEY_ACTION_LABELS: Record<KeyAction, string> = {
  Tab: 'Tab（下一焦点）',
  'Shift+Tab': 'Shift+Tab（上一焦点）',
  Enter: 'Enter（激活）',
  Space: 'Space（激活/勾选）',
  Escape: 'Escape（退出）',
  ArrowUp: '↑ 上移（组内）',
  ArrowDown: '↓ 下移（组内）',
  F6: 'F6（下一分区）',
  'Shift+F6': 'Shift+F6（上一分区）',
};

/** 控件触发后的行为（练习页的“可交互脚本”） */
export interface ControlBehavior {
  /** 打开的弹窗 id */
  opensDialog?: string;
  /** 关闭当前顶层弹窗 */
  closeTopDialog?: boolean;
  /** 关闭后不恢复焦点（焦点丢失缺陷演示用） */
  closeTopDialogLoseFocus?: boolean;
  /** 动态移除的控件 id 列表 */
  removeControls?: string[];
  /** 隐藏/恢复的控件 id 列表 */
  hideControls?: string[];
  unhideControls?: string[];
}

export interface ControlDef {
  id: string;
  label: string;
  type: ControlType;
  /** 所属静态分区 id；弹窗内控件写弹窗内的区域 id */
  regionId: string;
  /** 同组控件支持 ↑/↓ 切换（如列表行） */
  groupId?: string;
  behavior?: ControlBehavior;
}

export interface RegionDef {
  id: string;
  label: string;
  role: LandmarkRole;
  /** 弹窗 id：仅该弹窗打开时区域才可用 */
  dialogId?: string;
}

export interface DialogDef {
  id: string;
  label: string;
  /** 允许嵌套：在该弹窗打开期间可再打开的弹窗 id */
  childDialogIds?: string[];
}

export interface PracticeConfig {
  id: string;
  name: string;
  description: string;
  /** 内置有缺陷配置的标记，用于 UI 提示 */
  builtinFlawed?: boolean;
  regions: RegionDef[];
  controls: ControlDef[];
  dialogs: DialogDef[];
}

/** 一次验收步骤：从起始控件出发，执行键盘动作，预期焦点到达目标 */
export interface AcceptanceStep {
  id: string;
  title: string;
  startControlId: string;
  action: KeyAction;
  expectedControlId: string;
  expectedRegionId: string;
  note?: string;
}

export type StepOutcome =
  | 'ok'
  | 'no-effect'
  | 'region-moved'
  | 'hidden-skipped'
  | 'focus-lost';

export const OUTCOME_LABELS: Record<StepOutcome, string> = {
  ok: '符合预期',
  'no-effect': '动作无作用',
  'region-moved': '焦点移到另一区',
  'hidden-skipped': '控件隐藏后被跳过',
  'focus-lost': '焦点丢失',
};

export interface FocusSnapshot {
  /** 焦点控件 id；body 等无 id 元素获得焦点时为 null */
  focusControlId: string | null;
  regionId: string | null;
  regionLabel: string | null;
  /** 当前可操作（可到达）的分区列表，含弹窗分区 */
  availableRegions: Array<{ id: string; label: string; role: LandmarkRole }>;
  /** 文档中当前可聚焦的控件 id，按 Tab 顺序 */
  tabbableIds: string[];
}

export interface StepRecord {
  stepId: string;
  index: number;
  action: KeyAction;
  before: FocusSnapshot;
  after: FocusSnapshot;
  outcome: StepOutcome;
  /** 被跳过的隐藏/已移除控件 id（hidden-skipped 时） */
  skippedControlIds: string[];
  /** 是否与预期一致 */
  matchesExpectation: boolean;
  /** 偏离说明（首次偏离由运行器写入） */
  deviation?: string;
  /** 弹窗关闭且原物件消失时，规则规定的替代位置说明 */
  fallbackNote?: string;
}

export interface RunRecord {
  id: string;
  configId: string;
  startedAt: number;
  finishedAt: number;
  /** 运行时所用步骤快照的哈希，用于对齐两次结果 */
  stepsHash: string;
  stepTitles: string[];
  stepRecords: StepRecord[];
  /** 第一个偏离的步骤序号（0 起），全部符合为 null */
  firstDeviationIndex: number | null;
  passed: boolean;
  label: string;
}
