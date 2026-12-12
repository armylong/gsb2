// 共享类型定义

export interface VoyageInfo {
  id: number;
  name: string;
  tideBias: number;
}

export interface LineInfo {
  name: string;
  vertices: [number, number][];
  lengthM: number;
}

export interface MissingSeg {
  line: number;
  seg: number;
}

export interface Manifest {
  generatedAt: string;
  params: {
    lineCount: number;
    voyageCount: number;
    pointsPerLine: number;
    totalPoints: number;
    spacingM: number;
    segPoints: number;
    chunkPoints: number;
    segPerLine: number;
    chunkPerLine: number;
    pointRecordBytes: number;
    echoRecordBytes: number;
    maxCorrectionVersion: number;
    skeletonSamplesPerLine: number;
    correctionsPerLine: number;
  };
  files: {
    skeleton: string;
    corrections: string;
    schedule: string;
    chunkTemplate: string;
    rawTemplate: string;
    echoTemplate: string;
  };
  lines: LineInfo[];
  voyages: VoyageInfo[];
  crossing: {
    x: number;
    y: number;
    s: [number, number];
    nearestIdx: [number, number];
  };
  missingSegments: MissingSeg[];
}

export interface ChunkData {
  line: number;
  voyage: number;
  chunk: number;
  xs: Float32Array;
  ys: Float32Array;
  ss: Float32Array;
  depths: Float32Array;
  ids: Uint32Array;
}

export interface Selection {
  line: number;
  voyage: number;
  index: number;
}

export type ViewMode = 'live' | 'pinned';

/** 固定复核链接：pin 时刻每线的全量版本表（紧凑 base64 编码进 URL hash） */
export interface PinnedSnapshot {
  pinnedAt: number;
  noticeCount: number;
  /** 每线一段 base64 编码的 Uint8Array（seg * (maxVer+1) * voyageCount） */
  versionsB64: string[];
}

export interface AuditSample {
  reqId: number;
  t0: number;
  latencyMs: number;
  cold: boolean; // 是否发生了切片网络等待
  source: string;
  mode: ViewMode;
  line: number;
  voyage: number;
  index: number;
  pointId: number;
  s: number;
  x: number;
  y: number;
  rawDepth: number | null;
  effectiveVersion: number | null;
  correctionOffset: number;
  effectiveDepth: number | null;
  segmentAvailable: boolean;
  staleDropped: number;
  chunksLoaded: number;
  bytesLoaded: number;
}

export interface NoticeRecord {
  seq: number;
  arriveMs: number;
  line: number;
  seg: number;
  version: number;
  voyage: number;
  appliedAt: number;
  outOfOrder: boolean; // 比已有版本旧时为 true（不会覆盖）
}
