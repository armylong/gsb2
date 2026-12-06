import type {
  Bucket,
  RawReading,
  RowInfo,
  Segment,
  SegmentKind,
  WindowStats,
} from '../types';

export interface RoomModel {
  rows: RowInfo[];
  segments: Segment[];
}

/** 超过此时长(分钟)的区间视为"漏抄长区间" */
export const GAP_MINUTES = 120;

export function parseTime(t: string): number {
  return new Date(t).getTime();
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 本地时间格式化: 'MM-dd HH:mm' 或带年份 */
export function fmtTime(ms: number, withDate = true): string {
  const d = new Date(ms);
  const base = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return withDate ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${base}` : base;
}

export function fmtTimeFull(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const round3 = (x: number) => Math.round(x * 1000) / 1000;

export const KIND_LABEL: Record<SegmentKind, string> = {
  normal: '正常',
  zero: '零用电(相邻相等)',
  gap: '长区间(漏抄)',
  swap: '换表边界',
  decrease: '读数倒退',
};

/**
 * 把一个房间的原始读数整理成:
 * - rows: 每行的处置状态(重复日期/倒退/换表), 顺序按时间
 * - segments: 相邻两笔"有效"读数之间的区间, 用量与平均功率
 */
export function buildRoomModel(room: string, readings: RawReading[]): RoomModel {
  const mine = readings
    .map((r, i) => ({ r, i }))
    .filter((x) => x.r.room === room)
    .sort((a, b) => parseTime(a.r.time) - parseTime(b.r.time) || a.i - b.i);

  // 1) 日期重复: 同一时刻的多条归为一组, 采用输入顺序的最后一条
  const groups: Array<Array<{ r: RawReading; i: number }>> = [];
  for (const item of mine) {
    const g = groups[groups.length - 1];
    if (g && parseTime(g[0].r.time) === parseTime(item.r.time)) g.push(item);
    else groups.push([item]);
  }

  const rows: RoomModel['rows'] = [];
  const effective: RawReading[] = [];
  for (const g of groups) {
    const used = g[g.length - 1].r;
    const conflict = g.length > 1 && g.some((x) => x.r.value !== used.value);
    g.forEach((x, idx) => {
      const isUsed = idx === g.length - 1;
      const status: RoomModel['rows'][number]['status'] = [];
      if (g.length > 1) {
        if (!isUsed) status.push('duplicate-ignored');
        else status.push(conflict ? 'duplicate-conflict' : 'duplicate-used');
      }
      rows.push({ reading: x.r, status, effective: isUsed });
    });
    effective.push(used);
  }

  // 2) 相邻有效读数 → 段
  const segments: Segment[] = [];
  const rowById = new Map(rows.map((r) => [r.reading.id, r]));
  for (let k = 1; k < effective.length; k++) {
    const start = effective[k - 1];
    const end = effective[k];
    const startMs = parseTime(start.time);
    const endMs = parseTime(end.time);
    const hours = (endMs - startMs) / 3_600_000;
    let kind: SegmentKind;
    let usage: number | null = null;
    let avgPower: number | null = null;

    if (end.meterSwap) {
      // 换表: 两块表的累计量不可相减
      kind = 'swap';
      rowById.get(end.id)?.status.push('swap-start');
    } else if (end.value < start.value) {
      // 读数倒退: 疑似笔误, 本段不计
      kind = 'decrease';
      rowById.get(end.id)?.status.push('decrease');
    } else {
      usage = round3(end.value - start.value);
      avgPower = hours > 0 ? round3(usage / hours) : null;
      if (usage === 0) kind = 'zero';
      else if (endMs - startMs > GAP_MINUTES * 60_000) kind = 'gap';
      else kind = 'normal';
    }
    segments.push({
      id: `${start.id}->${end.id}`,
      room,
      start,
      end,
      startMs,
      endMs,
      hours: round3(hours),
      usage,
      avgPower,
      kind,
    });
  }
  return { rows, segments };
}

/**
 * 段 → 展示/统计用的时间块。
 * long: 段原样保留(长区间的总量是实测的, 但内部分布未知 → 标记估算);
 * split: 按 granularity 分钟均匀切开, 所有切出的小块都是补算值。
 */
export function buildItems(
  segments: Segment[],
  granularityMin: 15 | 60,
  splitMode: 'long' | 'split',
): Bucket[] {
  const items: Bucket[] = [];
  for (const s of segments) {
    if (s.usage == null || s.avgPower == null) continue;
    const durMin = (s.endMs - s.startMs) / 60_000;
    if (splitMode === 'long' || durMin <= granularityMin) {
      items.push({
        id: `b:${s.id}`,
        room: s.room,
        startMs: s.startMs,
        endMs: s.endMs,
        v0: s.start.value,
        v1: s.end.value,
        usage: s.usage,
        avgPower: s.avgPower,
        estimated: splitMode === 'split' ? false : s.kind === 'gap',
        kind: s.kind,
        segmentId: s.id,
      });
    } else {
      const n = Math.ceil(durMin / granularityMin);
      const step = (s.endMs - s.startMs) / n;
      for (let i = 0; i < n; i++) {
        const a = s.startMs + i * step;
        const b = s.startMs + (i + 1) * step;
        const u = (s.usage * (b - a)) / (s.endMs - s.startMs);
        items.push({
          id: `b:${s.id}#${i}`,
          room: s.room,
          startMs: a,
          endMs: b,
          v0: s.start.value + (s.usage * (a - s.startMs)) / (s.endMs - s.startMs),
          v1: s.start.value + (s.usage * (b - s.startMs)) / (s.endMs - s.startMs),
          usage: u,
          avgPower: u / ((b - a) / 3_600_000),
          estimated: true,
          kind: s.kind,
          segmentId: s.id,
        });
      }
    }
  }
  return items;
}

/** 窗口统计: 最大平均功率、覆盖比例、用到的段 */
export function windowStats(
  segments: Segment[],
  items: Bucket[],
  w0: number,
  w1: number,
  hideEst: boolean,
): WindowStats {
  const winMs = Math.max(1, w1 - w0);
  let usageTotal = 0;
  let usageConfirmed = 0;
  let coveredMs = 0;
  let coveredEstMs = 0;
  let maxAvg: number | null = null;
  let maxItem: Bucket | null = null;

  for (const it of items) {
    const a = Math.max(it.startMs, w0);
    const b = Math.min(it.endMs, w1);
    if (b <= a) continue;
    const frac = (b - a) / (it.endMs - it.startMs);
    const u = it.usage * frac;
    usageTotal += u;
    if (it.estimated) coveredEstMs += b - a;
    else {
      coveredMs += b - a;
      usageConfirmed += u;
    }
    const visible = !hideEst || !it.estimated;
    if (visible && (maxAvg == null || it.avgPower > maxAvg)) {
      maxAvg = it.avgPower;
      maxItem = it;
    }
  }

  const segmentsUsed = segments.filter((s) => s.endMs > w0 && s.startMs < w1);
  return {
    usageTotal: round3(usageTotal),
    usageConfirmed: round3(usageConfirmed),
    maxAvg,
    maxItem,
    coverage: Math.min(1, coveredMs / winMs),
    coverageWithEst: Math.min(1, (coveredMs + coveredEstMs) / winMs),
    segmentsUsed,
  };
}
