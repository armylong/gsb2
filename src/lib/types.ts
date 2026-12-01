import type { Arc } from './geometry';

export type LayerKind = 'candidate' | 'occlusion';
export type HandleKind = 'start' | 'end';

export interface Plan {
  id: string;
  name: string;
  /** 手工画的候选观察窗口 */
  candidates: Arc[];
  /** 固定遮挡区 */
  occlusions: Arc[];
  snapEnabled: boolean;
  /** 当前选中的层与弧，用于键盘细调 */
  selectedLayer: LayerKind;
  selectedArcIndex: number;
  selectedHandle: HandleKind;
  /** 列表点击后在圈上高亮的单段 */
  highlight: Arc | null;
}

export interface AppState {
  plans: Plan[];
  activePlanId: string;
  version: number;
}
