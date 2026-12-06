// ============================================================
// 虚构数据：渡口、航线、时刻、水位。全部地名与数字均为课堂虚构。
// 时间统一用「从第 1 天 00:00 起的分钟数」表示，可超过 1440（即次日）。
// ============================================================

export interface Stop {
  id: string;
  name: string;
  minTransfer: number; // 在此渡口转船的最少分钟数
}

export interface Route {
  id: string;
  from: string; // Stop.id
  to: string;
  duration: number; // 航程分钟
  waterMin: number; // 可通航水位下限（米）
  waterMax: number; // 可通航水位上限（米）
  departures: number[]; // 每天开船时刻（分钟，可 >1440 表示次日）
}

export interface WaterPoint {
  id: number;
  t: number; // 分钟
  level: number; // 水位（米）
}

/** 把 "HH:MM"（小时可 >=24，如 25:10 表示次日 01:10）解析成分钟 */
export function parseHM(s: string): number | null {
  const m = /^\s*(\d{1,2}):([0-5]\d)\s*$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  if (h > 47) return null;
  return h * 60 + Number(m[2]);
}

/** 分钟 → "08:20" / "次日 01:30" */
export function fmt(t: number): string {
  const day = Math.floor(t / 1440);
  const mm = t % 1440;
  const h = String(Math.floor(mm / 60)).padStart(2, '0');
  const m = String(mm % 60).padStart(2, '0');
  if (day === 0) return `${h}:${m}`;
  if (day === 1) return `次日 ${h}:${m}`;
  return `第${day + 1}天 ${h}:${m}`;
}

/** 分钟 → 纯 "HH:MM"，小时可超 24（如 "25:00"），用于可编辑输入框 */
export function fmtHM(t: number): string {
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

function hm(s: string): number {
  const v = parseHM(s);
  if (v === null) throw new Error(`bad time ${s}`);
  return v;
}

export const STOPS: Stop[] = [
  { id: 'A', name: '青石渡', minTransfer: 5 },
  { id: 'B', name: '白鹭洲', minTransfer: 10 },
  { id: 'C', name: '芦苇港', minTransfer: 15 },
  { id: 'D', name: '石门镇', minTransfer: 5 },
];

export const STOP_BY_ID: Record<string, Stop> = Object.fromEntries(STOPS.map((s) => [s.id, s]));

// 航线图：A — B — C — D，另有 A ↔ C 直达快船（跳过半路停靠，所以慢）
export const ROUTES: Route[] = [
  {
    id: 'R1', from: 'A', to: 'B', duration: 40, waterMin: 1.0, waterMax: 3.2,
    departures: ['06:30', '08:20', '10:10', '12:00', '14:30', '16:20', '18:10', '20:00', '22:30', '25:00', '27:30'].map(hm),
  },
  {
    id: 'R2', from: 'B', to: 'A', duration: 40, waterMin: 1.0, waterMax: 3.2,
    departures: ['07:10', '09:00', '11:00', '13:20', '15:10', '17:00', '19:20', '21:10', '23:40', '26:10'].map(hm),
  },
  {
    id: 'R3', from: 'B', to: 'C', duration: 35, waterMin: 1.4, waterMax: 3.6,
    departures: ['06:50', '09:25', '11:40', '13:50', '15:40', '17:50', '19:40', '21:50', '23:20', '26:00'].map(hm),
  },
  {
    id: 'R4', from: 'C', to: 'B', duration: 35, waterMin: 1.4, waterMax: 3.6,
    departures: ['07:30', '09:50', '12:10', '14:20', '16:30', '18:40', '20:30', '22:40', '24:50', '27:00'].map(hm),
  },
  {
    id: 'R5', from: 'C', to: 'D', duration: 50, waterMin: 0.8, waterMax: 2.6,
    departures: ['07:20', '10:30', '13:00', '15:20', '17:40', '20:10', '22:20', '24:40', '26:30'].map(hm),
  },
  {
    id: 'R6', from: 'D', to: 'C', duration: 50, waterMin: 0.8, waterMax: 2.6,
    departures: ['08:00', '10:50', '13:40', '16:00', '18:20', '20:50', '23:00', '25:20', '27:40'].map(hm),
  },
  {
    id: 'R7', from: 'A', to: 'C', duration: 80, waterMin: 1.2, waterMax: 3.4,
    departures: ['09:00', '13:00', '17:00', '21:00'].map(hm),
  },
  {
    id: 'R8', from: 'C', to: 'A', duration: 80, waterMin: 1.2, waterMax: 3.4,
    departures: ['08:00', '12:00', '16:00', '20:00'].map(hm),
  },
];

export const ROUTE_BY_ID: Record<string, Route> = Object.fromEntries(ROUTES.map((r) => [r.id, r]));

/** 默认水位曲线：整天都在所有航段的可通航窗口内 */
export const DEFAULT_WATER: WaterPoint[] = [
  { id: 1, t: hm('00:00'), level: 2.0 },
  { id: 2, t: hm('06:00'), level: 2.3 },
  { id: 3, t: hm('09:00'), level: 1.8 },
  { id: 4, t: hm('12:00'), level: 2.2 },
  { id: 5, t: hm('15:00'), level: 2.4 },
  { id: 6, t: hm('18:00'), level: 2.0 },
  { id: 7, t: hm('21:00'), level: 1.9 },
  { id: 8, t: hm('24:00'), level: 2.2 },
  { id: 9, t: hm('30:00'), level: 2.0 },
  { id: 10, t: hm('36:00'), level: 2.1 },
];

/** 演练三的水位：10:45 前后有一次落潮低谷，C→D 的 10:30 班会撞上 */
export const PRESET3_WATER: WaterPoint[] = [
  { id: 1, t: hm('00:00'), level: 2.0 },
  { id: 2, t: hm('06:00'), level: 2.2 },
  { id: 3, t: hm('09:00'), level: 1.8 },
  { id: 4, t: hm('10:00'), level: 1.6 },
  { id: 5, t: hm('10:45'), level: 0.5 },
  { id: 6, t: hm('11:30'), level: 1.5 },
  { id: 7, t: hm('12:00'), level: 1.6 },
  { id: 8, t: hm('15:00'), level: 2.2 },
  { id: 9, t: hm('18:00'), level: 2.0 },
  { id: 10, t: hm('24:00'), level: 2.1 },
  { id: 11, t: hm('30:00'), level: 2.0 },
  { id: 12, t: hm('36:00'), level: 2.0 },
];

export interface Preset {
  label: string;
  note: string;
  origin: string;
  dest: string;
  earliest: string;
  mode: 'fastest' | 'fewest';
  water: WaterPoint[];
}

export const PRESETS: Preset[] = [
  {
    label: '演练一：当天可走',
    note: '默认水位，青石渡 08:00 后出发去石门镇，当天中午前可到。',
    origin: 'A', dest: 'D', earliest: '08:00', mode: 'fastest', water: DEFAULT_WATER,
  },
  {
    label: '演练二：跨日转船',
    note: '青石渡 21:30 后才走，要在白鹭洲、芦苇港接上末班船，到石门镇已是次日。',
    origin: 'A', dest: 'D', earliest: '21:30', mode: 'fastest', water: DEFAULT_WATER,
  },
  {
    label: '演练三：看着能赶上，其实过不了水位',
    note: '10:45 前后落潮。芦苇港 10:30 去石门镇的船，等船时间够、看着能赶上，但途中水位低于 0.8 米，不能通航。',
    origin: 'A', dest: 'D', earliest: '08:00', mode: 'fastest', water: PRESET3_WATER,
  },
];
