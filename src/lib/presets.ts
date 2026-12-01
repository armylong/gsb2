import type { Arc } from './geometry';
import type { Plan } from './types';
import { uid } from './id';

export interface OcclusionPreset {
  id: string;
  name: string;
  description: string;
  candidates: Arc[];
  occlusions: Arc[];
}

/**
 * 内置示例：角度均为样例数字。
 * A 跨 0° 线的遮挡；B 遮挡边界与窗口刚好碰边；C 整圈全部遮住。
 */
export const OCCLUSION_PRESETS: OcclusionPreset[] = [
  {
    id: 'preset-cross-zero',
    name: '跨 0° 遮挡',
    description: '遮挡从 330° 跨过正上方延伸到 30°，演示跨零切分与合并。',
    candidates: [
      { start: 300, span: 90 },
      { start: 20, span: 100 },
    ],
    occlusions: [{ start: 330, span: 60 }],
  },
  {
    id: 'preset-edge-touch',
    name: '刚好碰边',
    description: '两段遮挡的边界分别落在窗口起终点 40° 与 160° 上，剩余区间不损失跨度。',
    candidates: [{ start: 40, span: 120 }],
    occlusions: [
      { start: 0, span: 40 },
      { start: 160, span: 50 },
    ],
  },
  {
    id: 'preset-full-cover',
    name: '全部遮住',
    description: '一段 360° 整圈遮挡，任何窗口都没有可见天空。',
    candidates: [
      { start: 315, span: 120 },
      { start: 25, span: 110 },
    ],
    occlusions: [{ start: 0, span: 360 }],
  },
];

export function makePlan(partial?: Partial<Plan>): Plan {
  return {
    id: uid('plan'),
    name: partial?.name ?? '观察方案',
    candidates: partial?.candidates ?? [
      { start: 315, span: 120 },
      { start: 25, span: 110 },
    ],
    occlusions: partial?.occlusions ?? [{ start: 60, span: 35 }],
    snapEnabled: partial?.snapEnabled ?? true,
    selectedLayer: partial?.selectedLayer ?? 'candidate',
    selectedArcIndex: partial?.selectedArcIndex ?? 0,
    selectedHandle: partial?.selectedHandle ?? 'start',
    highlight: null,
  };
}

export function makeInitialState() {
  const plan = makePlan({ name: '方案 1' });
  return {
    version: 1,
    activePlanId: plan.id,
    plans: [plan],
  };
}
