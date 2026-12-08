// 应用与基准脚本共享的类型契约（window.__WAX_STATE__ / __WAX_PERF__ / __WAX__）。

export type EngineId = 'worker' | 'legacy';
export type ImageFormatId = 'image/jpeg' | 'image/png' | 'image/webp';

export interface CropRect {
  /** 源图像素坐标 */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SizePreset {
  id: string;
  label: string;
  width: number;
  height: number;
}

/** 一次导出所需的全部参数（在点击开始时从表单 + 当前选区快照）。 */
export interface ExportParams {
  filename: string;
  presetId: string;
  width: number;
  height: number;
  crop: CropRect;
  format: ImageFormatId;
  /** 0..1，仅对 JPEG/WebP 有意义 */
  quality: number;
}

export type JobStatus = 'running' | 'done' | 'canceled' | 'error' | 'stale';

export interface ProgressSample {
  /** performance.now() 时间戳 */
  t: number;
  progress: number;
  phase: string;
}

export interface JobState {
  id: number;
  engine: EngineId;
  status: JobStatus;
  phase: string;
  progress: number;
  presetId: string;
  width: number;
  height: number;
  format: ImageFormatId;
  quality: number;
  filename: string;
  startedAt: number;
  finishedAt?: number;
  elapsedMs?: number;
  bytes?: number;
  sha256?: string;
  downloadName?: string;
  error?: string;
  progressSamples: ProgressSample[];
}

export interface DownloadRecord {
  jobId: number;
  filename: string;
  bytes: number;
  width: number;
  height: number;
  format: ImageFormatId;
  quality: number;
  engine: EngineId;
  at: number;
  sha256?: string;
}

export interface WaxAppState {
  engine: EngineId;
  image: { src: string; width: number; height: number; complete: boolean };
  crop: CropRect;
  dialogOpen: boolean;
  job: JobState | null;
  downloads: DownloadRecord[];
}

export interface LongTaskRecord {
  startTime: number;
  duration: number;
  name: string;
}

export interface EventTimingRecord {
  name: string;
  startTime: number;
  duration: number;
  processingStart?: number;
  processingEnd?: number;
}

export interface KeyProbeRecord {
  key: string;
  code: string;
  /** 捕获监听器执行时的 performance.now() */
  at: number;
  /** 事件自身时间戳 */
  eventTs: number;
  /** 事件创建到捕获派发的延迟（主线程被长任务阻塞时会很大） */
  dispatchLag: number;
  rafAt?: number;
}

export interface PerfMark {
  name: string;
  t: number;
}

export interface WaxPerfProbe {
  installedAt: number;
  longtasks: LongTaskRecord[];
  events: EventTimingRecord[];
  keys: KeyProbeRecord[];
  marks: PerfMark[];
  /** 最近的帧间隔（ms），环形保留 */
  frameIntervals: number[];
}

export interface StaleSelfTestResult {
  /** 实际提交下载的任务 id */
  committed: number[];
  /** 因代际过期被丢弃的任务 id */
  discarded: number[];
  /** 结果落定顺序 */
  order: number[];
}

export interface WaxAutomation {
  version: string;
  setCrop: (rect: Partial<CropRect>) => void;
  getCrop: () => CropRect;
  resetCrop: () => void;
  /** 等同于点击“保存 / 导出印痕”，会动态加载导出 chunk */
  openExportDialog: () => void;
  exportApi?: {
    /** 用真实的任务代际防护代码跑一个乱序完成的合成用例 */
    selftestStaleGuard: () => Promise<StaleSelfTestResult>;
  };
}
