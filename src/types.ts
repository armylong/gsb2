// 一条手工抄录的电表读数(累计量, kWh)
export interface RawReading {
  id: string;
  room: string; // 'A' | 'B'
  time: string; // 'YYYY-MM-DDTHH:mm' 本地时间
  value: number; // 累计读数 kWh
  meterSwap: boolean; // 手工标记: 此条为换新表后的第一条读数
  note?: string;
}

export type RowStatus =
  | 'duplicate-ignored' // 日期重复, 此条被忽略
  | 'duplicate-used' // 日期重复, 采用此条
  | 'duplicate-conflict' // 日期重复且数值不一致, 采用此条
  | 'decrease' // 读数倒退
  | 'swap-start'; // 换表起点

export interface RowInfo {
  reading: RawReading;
  status: RowStatus[];
  effective: boolean; // 是否参与区间计算
}

// 相邻两笔有效读数之间的区间
export type SegmentKind =
  | 'normal' // 正常
  | 'zero' // 相邻相等(期间未用电)
  | 'gap' // 长区间(漏抄)
  | 'swap' // 换表边界, 用量不可算
  | 'decrease'; // 读数倒退, 用量不可算

export interface Segment {
  id: string; // `${start.id}->${end.id}`
  room: string;
  start: RawReading;
  end: RawReading;
  startMs: number;
  endMs: number;
  hours: number;
  usage: number | null; // kWh, swap/decrease 为 null
  avgPower: number | null; // kW
  kind: SegmentKind;
}

// 展示/统计用的最小时间块: 长区间模式 = 段本身; 拆分模式 = 均匀切出的小块
export interface Bucket {
  id: string;
  room: string;
  startMs: number;
  endMs: number;
  v0: number; // 块起点的累计值(实测或补算)
  v1: number;
  usage: number;
  avgPower: number;
  estimated: boolean; // 补算出来的值(非直接实测)
  kind: SegmentKind;
  segmentId: string;
}

export interface WindowRange {
  a: number; // ms
  b: number; // ms
}

export interface WindowStats {
  usageTotal: number; // 窗口内总用量(含估算, 按比例折算)
  usageConfirmed: number; // 其中实测口径的用量
  maxAvg: number | null; // 窗口内最大平均功率
  maxItem: Bucket | null;
  coverage: number; // 能确认的覆盖比例(实测时间/窗口时长)
  coverageWithEst: number; // 含估算的覆盖比例
  segmentsUsed: Segment[]; // 窗口压到的所有段(含换表/倒退)
}
