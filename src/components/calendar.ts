import { civilToOrdinal, daysInMonth } from '../core/dates';

export type ViewMode = 'year' | 'month';

export interface ViewDomain {
  mode: ViewMode;
  year: number;
  /** month 模式下的月份（1-12） */
  month: number | null;
  startOrd: number;
  endOrd: number; // 含
  totalDays: number;
}

export function yearDomain(year: number): ViewDomain {
  const startOrd = civilToOrdinal(year, 1, 1);
  const endOrd = civilToOrdinal(year, 12, 31);
  return { mode: 'year', year, month: null, startOrd, endOrd, totalDays: endOrd - startOrd + 1 };
}

export function monthDomain(year: number, month: number): ViewDomain {
  const startOrd = civilToOrdinal(year, month, 1);
  const endOrd = civilToOrdinal(year, month, daysInMonth(year, month));
  return { mode: 'month', year, month, startOrd, endOrd, totalDays: endOrd - startOrd + 1 };
}

export interface Geometry {
  width: number;
  padX: number;
  trackWidth: number;
  x: (ord: number) => number;
  /** 序数日 -> 百分比（用于弹性布局的 tooltip 定位） */
  xPct: (ord: number) => number;
}

export function makeGeometry(domain: ViewDomain, width: number, padX = 28): Geometry {
  const trackWidth = width - padX * 2;
  const span = domain.totalDays;
  const x = (ord: number): number =>
    padX + ((ord - domain.startOrd) / span) * trackWidth;
  const xPct = (ord: number): number => ((ord - domain.startOrd) / span) * 100;
  return { width, padX, trackWidth, x, xPct };
}

/** 把事件的有效范围裁剪到当前视图域，返回用于画条的序数区间；完全在域外则 null */
export function clipToDomain(
  low: number | null,
  high: number | null,
  domain: ViewDomain
): { low: number; high: number } | null {
  const lo = Math.max(low ?? domain.startOrd, domain.startOrd);
  const hi = Math.min(high ?? domain.endOrd, domain.endOrd);
  if (lo > hi) return null;
  return { low: lo, high: hi };
}
