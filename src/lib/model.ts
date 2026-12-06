/**
 * 虚构社区 · 借伞互助点的两期数据。
 *
 * 每次借伞都记在街区上；街区内的「伞站」数量固定，用于折算人均站点读数。
 * 刻意保留：0 次、缺数、无伞站（无法折算）、两期各有一组相同的数值。
 */

export const COMMUNITY = '虚构社区 · 借伞互助点';
export const DATA_NOTE = '虚构数据，仅用于图例试排，不对应真实社区。';

export type MonthId = 'mar' | 'apr';
export type Metric = 'count' | 'rate';
export type LinkMode = 'shared' | 'separate';

export const MONTH_IDS = ['mar', 'apr'] as const;
export const MONTH_LABEL: Record<MonthId, string> = { mar: '三月', apr: '四月' };
export const MONTH_LONG_LABEL: Record<MonthId, string> = {
  mar: '三月',
  apr: '四月',
};
export const METRIC_LABEL: Record<Metric, string> = {
  count: '借伞次数',
  rate: '按站点折算',
};
export const METRIC_UNIT: Record<Metric, string> = { count: '次', rate: '次/站' };
export const METRIC_SHORT: Record<Metric, string> = {
  count: '次',
  rate: '次 / 站',
};

export interface BlockSpec {
  id: string;
  name: string;
  /** 伞站数量；0 表示该街区没有伞站，无法折算 */
  stations: number;
  /** 简单矩形区块，坐标见 layout */
  x: number;
  y: number;
  w: number;
  h: number;
}

const CELL_W = 66;
const CELL_H = 52;
const GAP_X = 9;
const GAP_Y = 14;
const ORIGIN_X = 8;
const ORIGIN_Y = 8;

const RAW_BLOCKS: Array<{ id: string; name: string; stations: number }> = [
  { id: 'heyan', name: '河沿里', stations: 2 },
  { id: 'wuqiao', name: '梧桥弄', stations: 1 },
  { id: 'zhuanta', name: '砖塔前', stations: 2 },
  { id: 'huaishu', name: '槐树巷', stations: 0 },
  { id: 'laozhan', name: '老站西', stations: 3 },
  { id: 'dukou', name: '渡口北', stations: 1 },
  { id: 'shijie', name: '石阶口', stations: 0 },
  { id: 'ranfang', name: '染坊后', stations: 2 },
  { id: 'zhugan', name: '竹竿市', stations: 1 },
  { id: 'mopan', name: '磨盘街', stations: 3 },
  { id: 'dengzhan', name: '灯盏弄', stations: 2 },
  { id: 'jingting', name: '井亭子', stations: 2 },
];

export const BLOCKS: BlockSpec[] = RAW_BLOCKS.map((b, i) => ({
  ...b,
  x: ORIGIN_X + (i % 4) * (CELL_W + GAP_X),
  y: ORIGIN_Y + Math.floor(i / 4) * (CELL_H + GAP_Y),
  w: CELL_W,
  h: CELL_H,
}));

export const MAP_VIEW = { width: 320, height: 198 };

export type LoansByMonth = Record<MonthId, Record<string, number | null>>;

/** 借伞次数（原始读数）。null = 缺数。 */
export const LOANS: LoansByMonth = {
  mar: {
    heyan: 0,
    wuqiao: 12,
    zhuanta: 12,
    huaishu: 7,
    laozhan: 21,
    dukou: 5,
    shijie: 0,
    ranfang: null,
    zhugan: 9,
    mopan: 3,
    dengzhan: 14,
    jingting: 24,
  },
  apr: {
    heyan: 4,
    wuqiao: 16,
    zhuanta: 16,
    huaishu: null,
    laozhan: 25,
    dukou: 8,
    shijie: 2,
    ranfang: 11,
    zhugan: 12,
    mopan: 0,
    dengzhan: 19,
    jingting: 1,
  },
};

export const BLOCK_BY_ID: Record<string, BlockSpec> = Object.fromEntries(
  BLOCKS.map((b) => [b.id, b]),
);

export type ReadingState = 'value' | 'missing' | 'no-stations';

export interface Reading {
  blockId: string;
  /** 这条读数属于哪一期；两期合并统计时用来分组 */
  monthKey: MonthId;
  /** 原始借伞次数；缺数时为 null */
  loans: number | null;
  stations: number;
  /** 当前口径下的数值；不可得时为 null */
  value: number | null;
  state: ReadingState;
}

export function readBlock(
  block: BlockSpec,
  loans: number | null,
  metric: Metric,
  monthKey: MonthId = 'mar',
): Reading {
  if (loans === null) {
    return { blockId: block.id, monthKey, loans, stations: block.stations, value: null, state: 'missing' };
  }
  if (metric === 'count') {
    return { blockId: block.id, monthKey, loans, stations: block.stations, value: loans, state: 'value' };
  }
  if (block.stations <= 0) {
    return {
      blockId: block.id,
      monthKey,
      loans,
      stations: block.stations,
      value: null,
      state: 'no-stations',
    };
  }
  return {
    blockId: block.id,
    monthKey,
    loans,
    stations: block.stations,
    value: loans / block.stations,
    state: 'value',
  };
}

export function readingsForMonth(month: MonthId, metric: Metric): Reading[] {
  return BLOCKS.map((b) => readBlock(b, LOANS[month][b.id] ?? null, metric, month));
}

export function allReadings(metric: Metric): Record<MonthId, Reading[]> {
  return { mar: readingsForMonth('mar', metric), apr: readingsForMonth('apr', metric) };
}
