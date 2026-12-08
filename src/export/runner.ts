import type { ExportParams } from '../types';

export interface RunOutcome {
  blob: Blob;
  sha256: string;
  elapsedMs: number;
}

export interface ExportRunner {
  promise: Promise<RunOutcome>;
  /** 取消任务：Worker 立即 terminate；旧版置取消标志并在下一个检查点退出。 */
  cancel: () => void;
}

export type ProgressHandler = (progress: number, phase: string) => void;

export interface Exporter {
  start(params: ExportParams, source: HTMLImageElement, onProgress: ProgressHandler): ExportRunner;
}
