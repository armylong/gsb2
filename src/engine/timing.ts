/**
 * 动效剖面与统一时序。
 *
 * 设计原则：
 * - `full`（普通动效）：保留位移 / 淡入 / 高度过渡，时长刻意做得可感知，方便观察中途切换。
 * - `reduced`（减少动态）：非必要运动全部归零，操作即时落点；
 *   但「临时提示的阅读时长」不在此列 —— 两种剖面使用完全相同的阅读时间，
 *   保证开启减少动态后信息不会少、阅读时间不会被压缩。
 */

export type MotionProfile = 'full' | 'reduced';

export type ExampleId = 'views' | 'expand' | 'toast';
export type StageSide = 'full' | 'reduced';
export type SurfaceId = ExampleId | 'system';
export type LogSide = StageSide | 'global';

export interface ProfileTiming {
  /** 视图切换进场动画（ms） */
  viewEnterMs: number;
  /** 展开 / 收起高度过渡（ms） */
  revealMs: number;
  /** 设置探针位移动画（ms） */
  travelMs: number;
  /** 提示条进 / 出场动画（ms） */
  toastMotionMs: number;
  /** 提示消息在两边共同保留的阅读时长（ms，与剖面无关） */
  toastReadMs: number;
  /** 提示退场停留（ms），用于把移除时刻算清楚 */
  toastExitMs: number;
}

export const TIMING: Record<MotionProfile, ProfileTiming> = {
  full: {
    viewEnterMs: 280,
    revealMs: 340,
    travelMs: 1400,
    toastMotionMs: 220,
    toastReadMs: 5200,
    toastExitMs: 200,
  },
  reduced: {
    viewEnterMs: 0,
    revealMs: 0,
    travelMs: 0,
    toastMotionMs: 0,
    // 关键：减少动态不缩短阅读时间
    toastReadMs: 5200,
    toastExitMs: 0,
  },
};

export const PROFILE_LABEL: Record<MotionProfile, string> = {
  full: '普通动效',
  reduced: '减少动态',
};

export const EXAMPLE_META: Record<
  ExampleId,
  { index: string; title: string; subtitle: string; anchor: string }
> = {
  views: {
    index: '01',
    title: '视图切换',
    subtitle: '标签页切换后，内容是否完整到达？',
    anchor: 'example-views',
  },
  expand: {
    index: '02',
    title: '展开内容',
    subtitle: '高度过渡、快速连点与中途反向，最终落点以最后一次操作为准。',
    anchor: 'example-expand',
  },
  toast: {
    index: '03',
    title: '临时提示',
    subtitle: '消息在两种方式下内容一致、阅读时间一致，重置时连未显示的排队消息一起清掉。',
    anchor: 'example-toast',
  },
};

export function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - clamped, 3);
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(
    d.getMilliseconds(),
    3,
  )}`;
}

export function formatMs(ms: number): string {
  return `${Math.round(ms)}ms`;
}
