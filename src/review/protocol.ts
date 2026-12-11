// 主线程 ↔ 解析 Worker 的消息协议。
// 数据行格式：箱号|入垛时间ms|槽位|宽|高|深
export interface ParseChunkMsg {
  type: 'chunk';
  data: string;
}
export interface ParseEndMsg {
  type: 'end';
}
export type WorkerInMsg = ParseChunkMsg | ParseEndMsg;

export interface ProgressMsg {
  type: 'progress';
  parsed: number;
}
export interface DoneMsg {
  type: 'done';
  ids: string[];
  slots: Uint32Array;
  times: Float64Array;
  dims: Float32Array;
  gridW: number;
  gridD: number;
  count: number;
}
export interface WorkerErrorMsg {
  type: 'error';
  message: string;
}
export type WorkerOutMsg = ProgressMsg | DoneMsg | WorkerErrorMsg;

export interface StackPayload {
  ids: string[];
  slots: Uint32Array;
  times: Float64Array;
  dims: Float32Array;
  gridW: number;
  gridD: number;
  count: number;
}
