/**
 * 动效剖面与统一时序。
 *
 * 本演示的核心约定：
 * - `full`（普通动效）：保留可感知的位移 / 淡入 / 高度过渡，方便观察中途切换与竞态；
 * - `reduced`（减少动态）：运动时长归零，操作即时落点，但渲染内容、动作语义、
 *   状态结果与「临时提示阅读时长」全部保持不变 —— 这正是回答
 *   「开了减少动态，信息会不会少一截」的实验控制变量。
 */

export type MotionProfile = 'full' | 'reduced';

/** 本页覆盖开关的三档：跟随系统 / 强制普通动效 / 强制减少动态。 */
export type OverrideMode = 'system' | MotionProfile;

export type ExampleId = 'views' | 'expand' | 'toast';

/** 对照栏位固定的实验变量：左 A 普通、右 B 减少。 */
export type PaneSide = MotionProfile;

export type SurfaceId = ExampleId | 'probe';

export type LogSide = PaneSide | 'global';

export interface ProfileTiming {
  /** 视图切换进场动画（ms） */
  viewEnterMs: number;
  /** 展开 / 收起的高度过渡（ms） */
  revealMs: number;
  /** 设置探针位移动画（ms） */
  probeTravelMs: number;
  /** 提示条进场动画（ms） */
  toastEnterMs: number;
  /** 提示条退场动画（ms） */
  toastExitMs: number;
  /** 提示消息在两边共同保留的阅读时长（ms，与剖面无关） */
  toastReadMs: number;
}

export const TIMING: Record<MotionProfile, ProfileTiming> = {
  full: {
    viewEnterMs: 300,
    revealMs: 360,
    probeTravelMs: 1600,
    toastEnterMs: 240,
    toastExitMs: 220,
    // 关键：减少动态不缩短阅读时间，两栏完全一致
    toastReadMs: 5200,
  },
  reduced: {
    viewEnterMs: 0,
    revealMs: 0,
    probeTravelMs: 0,
    toastEnterMs: 0,
    toastExitMs: 0,
    toastReadMs: 5200,
  },
};

export const TOAST_READ_SECONDS = (TIMING.full.toastReadMs / 1000).toFixed(1);

export const PROFILE_LABEL: Record<MotionProfile, string> = {
  full: '普通动效',
  reduced: '减少动态',
};

export const OVERRIDE_LABEL: Record<OverrideMode, string> = {
  system: '跟随系统',
  full: '完整动效',
  reduced: '减少动态',
};

export const EXAMPLE_META: Record<
  ExampleId,
  { index: string; title: string; question: string; anchor: string; syncHint: string }
> = {
  views: {
    index: '01',
    title: '视图切换',
    question: '标签页切走再切回，每个视图的内容是否完整到达？',
    anchor: 'example-views',
    syncHint: '同步工具条把同一个切换动作同时发给左右两栏',
  },
  expand: {
    index: '02',
    title: '展开内容',
    question: '高度过渡、快速连点、中途反向之后，最终展开的是不是最后一次操作要的内容？',
    anchor: 'example-expand',
    syncHint: '每个条目有独立代际通道；旧动画的完成通知过期即丢弃',
  },
  toast: {
    index: '03',
    title: '临时提示',
    question: '减少动态下提示文案是否一样多、阅读时间是否一样够？重置时排队消息会不会漏网？',
    anchor: 'example-toast',
    syncHint: '两栏共用同一套文案与 5.2s 阅读时长，队列模型一致',
  },
};

export const MATRIX_ORDER: string[] = [
  'views:full',
  'views:reduced',
  'expand:full',
  'expand:reduced',
  'toast:full',
  'toast:reduced',
  'probe',
];

export function easeOutCubic(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - c, 3);
}

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

/** 带毫秒的时钟，用于状态记录里的时间戳。 */
export function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(
    d.getMilliseconds(),
    3,
  )}`;
}

export function reasonLabel(reason: string): string {
  switch (reason) {
    case 'complete':
      return '动画完成';
    case 'instant':
      return '即时落点';
    case 'mode-switch':
      return '设置中途切换结算';
    case 'reset':
      return '重置';
    default:
      return reason;
  }
}
