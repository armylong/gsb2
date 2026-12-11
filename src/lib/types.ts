/** 工单 / 版本 / 敲键的领域类型，与 public/data/manifest.json 对应 */

export interface GapRange {
  startSec: number;
  endSec: number;
}

/** 一段连续已录区间：工单时刻区间 -> 文件内时刻区间（缺录区被剔除，不在文件里占位） */
export interface RecordedSegment {
  jobStart: number;
  jobEnd: number;
  fileStart: number;
  fileEnd: number;
}

export interface VersionMeta {
  label: string;
  file: string;
  fileSize: number;
  sha256: string;
  preRollSec: number;
  durationSec: number;
  gaps: GapRange[];
  segments: RecordedSegment[];
}

export interface StrikeVersionInfo {
  available: boolean;
}

export interface Strike {
  id: number;
  jobTimeSec: number;
  midi: number;
  keyLabel: string;
  velocity: number;
  suspect: boolean;
  note: string;
  versions: { pre: StrikeVersionInfo; post: StrikeVersionInfo };
}

export interface WorkOrder {
  id: string;
  title: string;
  instrument: string;
  technician: string;
  createdAt: string;
  durationSec: number;
  chunkSeconds: number;
  versions: { pre: VersionMeta; post: VersionMeta };
  strikes: Strike[];
}

export interface Manifest {
  schemaVersion: number;
  generatedAt: string;
  sampleRate: number;
  bytesPerSample: number;
  channels: number;
  chunkSeconds: number;
  workOrders: WorkOrder[];
}

export type VersionKey = 'pre' | 'post';

/** 试听位置状态：可听 / 落在该版缺录区 / 超出该版覆盖范围 */
export type PositionKind = 'audible' | 'gap' | 'uncovered';

export type PlaybackState =
  | 'idle'
  | 'loading-first' // 正在取首片（等候）
  | 'playing'
  | 'paused'
  | 'gap' // 播放头进入该版明确缺录区（不是网络问题）
  | 'blocked' // 网络原因暂时取不到（等候，区别于缺录）
  | 'ended';

export interface EngineStatus {
  state: PlaybackState;
  jobTimeSec: number;
  version: VersionKey;
  positionKind: PositionKind;
  message: string;
  pendingChunks: number;
  cachedChunks: number;
}
