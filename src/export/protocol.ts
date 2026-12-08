import type { ExportParams } from '../types';

// 主线程 ↔ 导出 Worker 的消息协议。
// 大图由 Worker 自行 fetch 同一个本地 URL 并解码，避免 35MP 位图在主线程 createImageBitmap。
export type WorkerRequest = {
  type: 'run';
  params: ExportParams;
  imageUrl: string;
};

export type WorkerResponse =
  | { type: 'progress'; progress: number; phase: string }
  | { type: 'done'; blob: Blob; sha256: string; elapsedMs: number }
  | { type: 'error'; message: string };
