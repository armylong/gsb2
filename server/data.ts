// Deterministic station fixtures + signal generation.
// Same station id always yields the same inventory entry, the same reading in the
// same sampling bucket, and the same history values for the same window.

import crypto from 'node:crypto';
import type {
  DutyNote,
  HistoryPayload,
  Reading,
  Station,
  StationSignal,
  StationsResponse,
} from '../shared/types.ts';
import { statusForValue } from '../shared/types.ts';

export const DATA_VERSION = 'fixture-2026-12-11.1';
export const HISTORY_STEP_MS = 60_000;
export const HISTORY_COUNT = 40_000;
/** Readings are stable inside a bucket, so repeated fetches are reproducible. */
export const READING_BUCKET_MS = 10_000;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedFrom(text: string): number {
  const digest = crypto.createHash('sha256').update(text).digest();
  return digest.readUInt32BE(0);
}

const STATION_FIXTURES: ReadonlyArray<
  Omit<Station, 'signal'> & { signal: Omit<StationSignal, 'phaseMin'> }
> = [
  {
    id: 'S-01',
    name: '东区一号泵站',
    area: '东区',
    line: 'A 线',
    equipment: '离心泵 P-101',
    metricName: '出口压力',
    unit: 'MPa',
    decimals: 2,
    nominal: 0.62,
    warning: 0.78,
    critical: 0.9,
    signal: { baseline: 0.6, amplitude: 0.09, periodMin: 360, noise: 0.012, spikeChance: 0.004 },
  },
  {
    id: 'S-02',
    name: '东区二号泵站',
    area: '东区',
    line: 'A 线',
    equipment: '离心泵 P-102',
    metricName: '出口压力',
    unit: 'MPa',
    decimals: 2,
    nominal: 0.6,
    warning: 0.76,
    critical: 0.88,
    signal: { baseline: 0.58, amplitude: 0.1, periodMin: 420, noise: 0.014, spikeChance: 0.005 },
  },
  {
    id: 'S-03',
    name: '南区换热站',
    area: '南区',
    line: 'B 线',
    equipment: '板式换热器 HX-201',
    metricName: '供水温度',
    unit: '°C',
    decimals: 1,
    nominal: 62,
    warning: 78,
    critical: 86,
    signal: { baseline: 62, amplitude: 7, periodMin: 720, noise: 1.1, spikeChance: 0.003 },
  },
  {
    id: 'S-04',
    name: '南区风机组',
    area: '南区',
    line: 'B 线',
    equipment: '送风机 F-204',
    metricName: '轴承温度',
    unit: '°C',
    decimals: 1,
    nominal: 54,
    warning: 72,
    critical: 82,
    signal: { baseline: 54, amplitude: 4, periodMin: 540, noise: 1.8, spikeChance: 0.004 },
  },
  {
    id: 'S-05',
    name: '西区配电间',
    area: '西区',
    line: 'C 线',
    equipment: '低压柜 LVD-301',
    metricName: '母线电流',
    unit: 'A',
    decimals: 0,
    nominal: 410,
    warning: 560,
    critical: 640,
    signal: { baseline: 405, amplitude: 48, periodMin: 180, noise: 9, spikeChance: 0.005 },
  },
  {
    id: 'S-06',
    name: '西区压缩机房',
    area: '西区',
    line: 'C 线',
    equipment: '螺杆压缩机 C-302',
    metricName: '排气压力',
    unit: 'MPa',
    decimals: 2,
    nominal: 0.98,
    warning: 1.24,
    critical: 1.36,
    signal: { baseline: 0.96, amplitude: 0.11, periodMin: 300, noise: 0.02, spikeChance: 0.006 },
  },
  {
    id: 'S-07',
    name: '北区锅炉房',
    area: '北区',
    line: 'D 线',
    equipment: '燃气锅炉 B-401',
    metricName: '炉膛温度',
    unit: '°C',
    decimals: 0,
    nominal: 820,
    warning: 960,
    critical: 1040,
    signal: { baseline: 815, amplitude: 42, periodMin: 480, noise: 22, spikeChance: 0.005 },
  },
  {
    id: 'S-08',
    name: '北区冷却塔',
    area: '北区',
    line: 'D 线',
    equipment: '冷却塔 CT-402',
    metricName: '回水温度',
    unit: '°C',
    decimals: 1,
    nominal: 30,
    warning: 40,
    critical: 45,
    signal: { baseline: 29.5, amplitude: 3.2, periodMin: 390, noise: 0.8, spikeChance: 0.003 },
  },
  {
    id: 'S-09',
    name: '东区计量泵',
    area: '东区',
    line: 'E 线',
    equipment: '计量泵 DP-501',
    metricName: '流量',
    unit: 'm³/h',
    decimals: 2,
    nominal: 12.5,
    warning: 15.8,
    critical: 17.2,
    signal: { baseline: 12.3, amplitude: 1.1, periodMin: 240, noise: 0.28, spikeChance: 0.005 },
  },
  {
    id: 'S-10',
    name: '南区空压机',
    area: '南区',
    line: 'E 线',
    equipment: '空压机 AC-502',
    metricName: '出气温度',
    unit: '°C',
    decimals: 1,
    nominal: 58,
    warning: 76,
    critical: 85,
    signal: { baseline: 57, amplitude: 5.5, periodMin: 330, noise: 1.6, spikeChance: 0.004 },
  },
  {
    id: 'S-11',
    name: '西区水泵房',
    area: '西区',
    line: 'F 线',
    equipment: '潜水泵 WP-601',
    metricName: '电机电流',
    unit: 'A',
    decimals: 1,
    nominal: 68,
    warning: 92,
    critical: 104,
    signal: { baseline: 66, amplitude: 8, periodMin: 210, noise: 2.2, spikeChance: 0.005 },
  },
  {
    id: 'S-12',
    name: '北区除尘器',
    area: '北区',
    line: 'F 线',
    equipment: '布袋除尘器 DF-602',
    metricName: '压差',
    unit: 'kPa',
    decimals: 1,
    nominal: 1.8,
    warning: 2.6,
    critical: 3.1,
    signal: { baseline: 1.75, amplitude: 0.22, periodMin: 450, noise: 0.06, spikeChance: 0.004 },
  },
];

function phaseFor(id: string): number {
  const r = mulberry32(seedFrom(id));
  return Math.floor(r() * 720);
}

export const STATIONS: Station[] = STATION_FIXTURES.map((f) => ({
  ...f,
  signal: { ...f.signal, phaseMin: phaseFor(f.id) },
}));

export function stationsResponse(): StationsResponse {
  return { stations: STATIONS, dataVersion: DATA_VERSION };
}

export function stationById(id: string): Station | undefined {
  return STATIONS.find((s) => s.id === id);
}

function round(value: number, decimals: number): number {
  const p = 10 ** decimals;
  return Math.round(value * p) / p;
}

/** Signal at an absolute time (ms), deterministic for a station. */
export function signalValue(station: Station, atMs: number): number {
  const t = atMs / 60_000;
  const { baseline, amplitude, periodMin, phaseMin, noise, spikeChance } = station.signal;
  const wave =
    Math.sin(((t + phaseMin) / periodMin) * Math.PI * 2) * 0.72 +
    Math.sin(((t + phaseMin * 1.7) / (periodMin * 2.9)) * Math.PI * 2) * 0.28;
  const minute = Math.floor(atMs / 60_000);
  const r = mulberry32(seedFrom(`${station.id}:${minute}`));
  const jitter = (r() * 2 - 1) * noise;
  let spike = 0;
  if (r() < spikeChance) {
    const dir = r() < 0.82 ? 1 : -1;
    spike = dir * amplitude * (1.6 + r() * 1.3);
  }
  return round(baseline + wave * amplitude + jitter + spike, station.decimals + 2);
}

export function readingAt(station: Station, atMs: number, dataVersion = DATA_VERSION): Reading {
  const sampledAt = Math.floor(atMs / READING_BUCKET_MS) * READING_BUCKET_MS;
  const value = round(signalValue(station, sampledAt), station.decimals);
  return {
    stationId: station.id,
    value,
    unit: station.unit,
    metricName: station.metricName,
    sampledAt,
    status: statusForValue(value, station.warning, station.critical),
    nominal: station.nominal,
    warning: station.warning,
    critical: station.critical,
    dataVersion,
  };
}

/** Aligns the history window to the step grid so repeated requests are identical. */
export function historyWindow(nowMs: number): { from: number; count: number; stepMs: number } {
  const stepMs = HISTORY_STEP_MS;
  const last = Math.floor(nowMs / stepMs) * stepMs;
  const count = HISTORY_COUNT;
  return { from: last - (count - 1) * stepMs, count, stepMs };
}

export function historyFor(
  station: Station,
  nowMs: number,
  window = historyWindow(nowMs),
): HistoryPayload {
  const values = new Array<number>(window.count);
  for (let i = 0; i < window.count; i++) {
    values[i] = round(signalValue(station, window.from + i * window.stepMs), station.decimals);
  }
  const fingerprint = crypto
    .createHash('sha256')
    .update(
      [
        station.id,
        DATA_VERSION,
        String(window.from),
        String(window.stepMs),
        String(window.count),
      ].join('|'),
    )
    .digest('hex')
    .slice(0, 16);
  return {
    stationId: station.id,
    metricName: station.metricName,
    unit: station.unit,
    decimals: station.decimals,
    nominal: station.nominal,
    warning: station.warning,
    critical: station.critical,
    from: window.from,
    stepMs: window.stepMs,
    count: window.count,
    values,
    generatedAt: nowMs,
    dataVersion: DATA_VERSION,
    fingerprint,
  };
}

/** Seed duty notes: deterministic per station, anchored before start-up. */
export function seedNotes(station: Station, nowMs: number): DutyNote[] {
  const r = mulberry32(seedFrom(`notes:${station.id}`));
  const names = ['王工', '李工', '赵工', '陈工'];
  const templates = [
    `巡检完成，${station.metricName}平稳。`,
    `已核对${station.equipment}运行参数，未见异常。`,
    `交接班检查：${station.metricName}读数正常，现场无渗漏。`,
  ];
  const count = 3;
  return Array.from({ length: count }, (_, i) => {
    const minutesAgo = 120 + i * 95 + Math.floor(r() * 40);
    return {
      id: `${station.id}-seed-${i + 1}`,
      stationId: station.id,
      text: templates[i % templates.length]!,
      author: names[Math.floor(r() * names.length)]!,
      createdAt: Math.floor((nowMs - minutesAgo * 60_000) / 60_000) * 60_000,
      source: 'seed' as const,
    };
  });
}
