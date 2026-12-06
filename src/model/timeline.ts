import { fullScan, summarize } from './matrix.ts';
import type { ScanSummary } from './matrix.ts';
import type { KeyComponent, KeyEvent, MatrixDims } from './types.ts';
import { keyId } from './types.ts';

/**
 * 时间轴把"按下/松开事件"和"扫描动作"摊平成一个确定性的步骤列表：
 *
 *   [初始扫描] [事件0] [扫描0] [事件1] [扫描1] ...
 *
 * 无论单步推进、拖动跳转还是自动播放，任意位置的状态都由同一个纯函数
 * 从头回放得到，因此单步与一口气跑到同一处的结果必然一致（见 timeline.test.ts）。
 */

export interface TimelineEntry {
  index: number;
  kind: 'scan' | 'event';
  /** kind=event 时对应的事件下标 */
  eventSeq?: number;
  /** kind=scan 时，这是第几遍扫描（从 0 开始） */
  scanSeq?: number;
  /** 走到这一步之后，实际按住的键 */
  pressed: Set<string>;
  /** 走到这一步之后，最近一遍扫描读到的键；event 步骤沿用上一遍结果 */
  lastRead: Set<string>;
  /** 仅 scan 步骤：本遍扫描摘要 */
  summary?: ScanSummary;
  label: string;
}

export interface TimelineData {
  dims: MatrixDims;
  components: KeyComponent;
  events: KeyEvent[];
  entries: TimelineEntry[];
}

/** 第 scanSeq 遍扫描在 entries 中的下标（含第 0 遍初始扫描） */
export function scanEntryIndex(scanSeq: number): number {
  return scanSeq * 2;
}

/** 第 eventSeq 个事件在 entries 中的下标 */
export function eventEntryIndex(eventSeq: number): number {
  return eventSeq * 2 + 1;
}

/** 给定 entry 下标，它内部包含的扫描次数（= 当前 scanSeq + 1） */
export function scansAtEntry(entryIndex: number): number {
  return Math.floor(entryIndex / 2) + 1;
}

/** 当前 entry 中正在展示的那一遍扫描序号（初始为 0） */
export function currentScanSeq(entryIndex: number): number {
  return Math.floor(entryIndex / 2);
}

export function buildTimeline(
  dims: MatrixDims,
  components: KeyComponent,
  events: KeyEvent[],
): TimelineData {
  const entries: TimelineEntry[] = [];
  const pressed = new Set<string>();

  const pushScan = (scanSeq: number) => {
    const { readSet } = fullScan(dims, components, pressed);
    entries.push({
      index: entries.length,
      kind: 'scan',
      scanSeq,
      pressed: new Set(pressed),
      lastRead: new Set(readSet),
      summary: summarize(pressed, readSet),
      label: `扫描 #${scanSeq + 1}`,
    });
  };

  const pushEvent = (ev: KeyEvent) => {
    if (ev.type === 'down') pressed.add(ev.keyId);
    else pressed.delete(ev.keyId);
    const lastRead = entries.length
      ? new Set(entries[entries.length - 1].lastRead)
      : new Set<string>();
    entries.push({
      index: entries.length,
      kind: 'event',
      eventSeq: ev.seq,
      pressed: new Set(pressed),
      lastRead,
      label: `${ev.type === 'down' ? '按下' : '松开'} ${ev.keyId}`,
    });
  };

  pushScan(0);
  events.forEach((ev, i) => {
    pushEvent(ev);
    pushScan(i + 1);
  });

  return { dims, components, events, entries };
}

export interface CellLocation {
  entryIndex: number;
  scanSeq: number;
  cellIndex: number;
}

/** 定位"第 scanSeq 遍扫描里第 cellIndex 个格子（行优先）"所在的 entry */
export function locateCell(scanSeq: number, cellIndex: number): CellLocation {
  return { entryIndex: scanEntryIndex(scanSeq), scanSeq, cellIndex };
}

/** 当前 entry 对应的扫描中，行 r 列 c 的格子序号 */
export function cellIndexOf(dims: MatrixDims, r: number, c: number): number {
  return r * dims.cols + c;
}

export interface PlaybackState {
  entryIndex: number;
  /** 扫描步骤内部再细分到第几格（-1 表示整遍扫描的汇总视图） */
  cellCursor: number;
}

export function initialPlayback(): PlaybackState {
  return { entryIndex: 0, cellCursor: -1 };
}

/** 从头回放到指定 entry + cell，得到当时状态（纯函数；entries 本身即回放产物） */
export function replayTo(
  timeline: TimelineData,
  entryIndex: number,
  cellCursor: number,
): TimelineEntry {
  void cellCursor;
  const clamped = Math.max(0, Math.min(entryIndex, timeline.entries.length - 1));
  return timeline.entries[clamped];
}

/** 每个 entry 内可停留的格点数：scan entry 为 cells+1（含汇总视图），event 为 1 */
export function stopsInEntry(timeline: TimelineData, entryIndex: number): number {
  const e = timeline.entries[entryIndex];
  if (!e) return 1;
  if (e.kind === 'event') return 1;
  return timeline.dims.rows * timeline.dims.cols + 1;
}

/** 把"全局微步骤"（每个扫描格算一步）换算成 entry + cellCursor */
export function microToEntryCell(timeline: TimelineData, micro: number): PlaybackState {
  const totalCells = timeline.dims.rows * timeline.dims.cols;
  let remaining = micro;
  for (let i = 0; i < timeline.entries.length; i++) {
    const stops = stopsInEntry(timeline, i);
    if (remaining < stops) {
      const e = timeline.entries[i];
      return {
        entryIndex: i,
        cellCursor: e.kind === 'scan' ? remaining - 1 : -1,
      };
    }
    remaining -= stops;
  }
  const last = timeline.entries.length - 1;
  return { entryIndex: last, cellCursor: timeline.entries[last].kind === 'scan' ? totalCells : -1 };
}

export function totalMicroSteps(timeline: TimelineData): number {
  return timeline.entries.reduce((sum, _, i) => sum + stopsInEntry(timeline, i), 0);
}

/** entry + cellCursor 反算全局微步骤（microToEntryCell 的逆运算） */
export function entryCellToMicro(timeline: TimelineData, entryIndex: number, cellCursor: number): number {
  let micro = 0;
  for (let i = 0; i < entryIndex; i++) micro += stopsInEntry(timeline, i);
  const e = timeline.entries[entryIndex];
  if (e?.kind === 'scan') micro += cellCursor + 1;
  return micro;
}

/** 每个键在事件序列里的最后状态，供 UI 还原"现在按住哪些键" */
export function pressedAfterEvents(events: KeyEvent[]): Set<string> {
  const pressed = new Set<string>();
  for (const ev of events) {
    if (ev.type === 'down') pressed.add(ev.keyId);
    else pressed.delete(ev.keyId);
  }
  return pressed;
}

export function emptyEvents(dims: MatrixDims): KeyEvent[] {
  void dims;
  return [];
}

export function makeEvent(seq: number, keyIdValue: string, type: 'down' | 'up'): KeyEvent {
  return { seq, keyId: keyIdValue, type };
}

export { keyId };
