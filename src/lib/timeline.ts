/**
 * 工单时刻 <-> 录音文件时刻 的分段映射。
 *
 * 每个版本由若干 RecordedSegment 组成：缺录区间被整体剔除，文件里不保留静音占位，
 * 因此 file = job - preRoll - 此前所有缺录时长。缺录之后的敲键在文件中的位置
 * 不会被前移；播放时按分段逆映射回工单时刻，两版始终对齐同一条工单时间轴。
 *
 * 本模块同时被页面、离线时序测试与复算脚本使用（scripts/verify.mjs 经构建产物引用）。
 */
import type { PositionKind, RecordedSegment, VersionMeta } from './types';

export const EPS = 1e-6;

/** 工单时刻 -> 文件秒；缺录 / 未覆盖返回 null */
export function jobToFile(segments: RecordedSegment[], jobSec: number): number | null {
  for (const s of segments) {
    if (jobSec >= s.jobStart - EPS && jobSec < s.jobEnd - EPS) {
      return s.fileStart + (jobSec - s.jobStart);
    }
  }
  return null;
}

/** 文件秒 -> 工单秒（文件只含已录样本，故必落在某段内） */
export function fileToJob(segments: RecordedSegment[], fileSec: number): number {
  for (const s of segments) {
    if (fileSec >= s.fileStart - EPS && fileSec < s.fileEnd - EPS) {
      return s.jobStart + (fileSec - s.fileStart);
    }
  }
  // 边界对齐（最后一个样本）
  const last = segments[segments.length - 1];
  if (Math.abs(fileSec - last.fileEnd) <= EPS) return last.jobEnd;
  throw new RangeError(`fileSec ${fileSec} 不在任何已录分段内`);
}

/** 判断工单时刻在某版本中的状态 */
export function classifyPosition(version: VersionMeta, jobSec: number): PositionKind {
  if (jobSec < version.preRollSec - EPS || jobSec >= version.durationSec - EPS) return 'uncovered';
  for (const g of version.gaps) {
    if (jobSec >= g.startSec - EPS && jobSec < g.endSec - EPS) return 'gap';
  }
  return 'audible';
}

/** 该版本覆盖的工单时刻总数（秒，已扣除缺录） */
export function recordedDuration(version: VersionMeta): number {
  return version.segments.reduce((acc, s) => acc + (s.fileEnd - s.fileStart), 0);
}

/** 找到包含某文件秒的分段 */
export function segmentAtFile(segments: RecordedSegment[], fileSec: number): RecordedSegment {
  for (const s of segments) {
    if (fileSec >= s.fileStart - EPS && fileSec < s.fileEnd - EPS) return s;
  }
  const last = segments[segments.length - 1];
  if (Math.abs(fileSec - last.fileEnd) <= EPS) return last;
  throw new RangeError(`fileSec ${fileSec} 不在任何已录分段内`);
}

/** 文件分片索引（按文件秒对齐 chunkSeconds） */
export function chunkIndexAtFile(chunkSeconds: number, fileSec: number): number {
  return Math.floor(Math.max(0, fileSec) / chunkSeconds);
}

export interface ChunkFileRange {
  index: number;
  fileStart: number;
  fileEnd: number; // 不含
}

/** 取某分片在文件内的秒区间（末片可能不足 chunkSeconds） */
export function chunkFileRange(version: VersionMeta, index: number, chunkSeconds: number): ChunkFileRange {
  const total = recordedDuration(version);
  const fileStart = index * chunkSeconds;
  const fileEnd = Math.min(total, fileStart + chunkSeconds);
  return { index, fileStart, fileEnd };
}

export interface JobSlice {
  jobStart: number;
  jobEnd: number;
  fileStart: number;
  fileEnd: number;
}

/**
 * 把一个文件分片与各已录分段求交，得到按工单时刻排列的可播切片。
 * 跨缺录边界的分片会被切成多个切片，缺录部分不调度——这是"声音不前移"的执行点。
 */
export function slicesForChunk(version: VersionMeta, index: number, chunkSeconds: number): JobSlice[] {
  const range = chunkFileRange(version, index, chunkSeconds);
  const out: JobSlice[] = [];
  for (const s of version.segments) {
    const fs = Math.max(range.fileStart, s.fileStart);
    const fe = Math.min(range.fileEnd, s.fileEnd);
    if (fe - fs <= EPS) continue;
    const offset = fs - s.fileStart;
    out.push({
      fileStart: fs,
      fileEnd: fe,
      jobStart: s.jobStart + offset,
      jobEnd: s.jobStart + offset + (fe - fs),
    });
  }
  return out;
}

/** 下一个可听位置：跳过缺录区，返回 null 表示到轴尾 */
export function nextAudibleJobTime(version: VersionMeta, jobSec: number): number | null {
  if (jobSec < version.preRollSec) return version.preRollSec;
  for (const g of version.gaps) {
    if (jobSec >= g.startSec - EPS && jobSec < g.endSec - EPS) return g.endSec;
  }
  return jobSec < version.durationSec ? jobSec : null;
}

/** 格式化 mm:ss.d */
export function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}
