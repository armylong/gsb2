export type ViewMode = 'table' | 'input' | 'output';

export interface LayerState {
  /** 底图线稿与采样点 */
  template: boolean;
  /** 当前稿的原笔迹（临摹 T 轨迹） */
  input: boolean;
  /** 当前稿的出图笔迹（Q 轨迹） */
  output: boolean;
  /** 存档旧稿对照 */
  oldDraft: boolean;
  /** 四杆机构与接点 */
  mechanism: boolean;
  /** 可达边界环 */
  reach: boolean;
  /** 测量标注 */
  measure: boolean;
  /** 同一笔位的另一杆姿态虚影 */
  ghostBranch: boolean;
}

export const DEFAULT_LAYERS: LayerState = {
  template: true,
  input: true,
  output: true,
  oldDraft: true,
  mechanism: true,
  reach: true,
  measure: true,
  ghostBranch: false,
};

export interface LogEntry {
  id: string;
  time: string;
  text: string;
  tone: 'info' | 'ok' | 'warn';
}
