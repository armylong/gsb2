import type {
  AdjustmentResult,
  ImportedTable,
  ImportedRow,
  Point,
  RouteModel,
  RouteRecord,
} from '../types';
import { addPoint, lengthOf } from './geometry';

/** 调整表列头（导出与读回共用同一套中文表头，另兼容英文别名） */
export const CSV_HEADERS = [
  '段号',
  '段ID',
  '段名',
  '朝向模式',
  '记录角度(度)',
  '累计方位原值(度)',
  '归一化方位(度)',
  '跨整圈数',
  '步数',
  '步长(m/步)',
  '段长(m)',
  '原位移dx(m)',
  '原位移dy(m)',
  '锁定',
  '分配方法',
  '权重',
  '校正dx(m)',
  '校正dy(m)',
  '修正后dx(m)',
  '修正后dy(m)',
  '修正后段长(m)',
  '修正后方位(度)',
] as const;

const ADJ_DX_HEADERS = ['修正后dx(m)', '修正后dx', '调整后dx(m)', 'adj_dx', 'dx_adj', 'adjDx'];
const ADJ_DY_HEADERS = ['修正后dy(m)', '修正后dy', '调整后dy(m)', 'adj_dy', 'dy_adj', 'adjDy'];
const ID_HEADERS = ['段ID', 'id', 'segment_id'];
const INDEX_HEADERS = ['段号', '段序号', 'index', 'no'];
const NAME_HEADERS = ['段名', 'name', 'segment'];

function csvNum(n: number): string {
  if (!Number.isFinite(n)) return '';
  // 6 位小数足够课堂米级复核，且保证读回重加误差在微米级
  return String(Number(n.toFixed(6)));
}

function csvCell(v: string | number): string {
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** 生成逐段调整表 CSV 文本（含 UTF-8 BOM，Excel 打开中文不乱码） */
export function buildAdjustmentCsv(
  route: RouteRecord,
  model: RouteModel,
  adjustment: AdjustmentResult,
): string {
  const methodLabel = adjustment.method === 'equal' ? '平均分配' : '长度比例';
  const lines: string[] = [CSV_HEADERS.join(',')];

  route.segments.forEach((seg, i) => {
    const rs = model.resolved[i];
    const as = adjustment.segments[i];
    const row = [
      i + 1,
      seg.id,
      seg.name,
      seg.angleMode === 'absolute' ? '绝对方位' : '相对转角',
      seg.angleInput === null ? '' : csvNum(seg.angleInput),
      rs?.cumulativeBearing === null || rs?.cumulativeBearing === undefined
        ? ''
        : csvNum(rs.cumulativeBearing),
      rs?.bearing === null || rs?.bearing === undefined ? '' : csvNum(rs.bearing),
      rs?.wrapTurns ?? 0,
      seg.steps === null ? '' : seg.steps,
      seg.pace === null ? '' : csvNum(seg.pace),
      rs?.length === null || rs?.length === undefined ? '' : csvNum(rs.length),
      as ? csvNum(as.original.dx) : '',
      as ? csvNum(as.original.dy) : '',
      seg.locked ? '是' : '否',
      methodLabel,
      as ? csvNum(as.weight) : '',
      as ? csvNum(as.correction.dx) : '',
      as ? csvNum(as.correction.dy) : '',
      as ? csvNum(as.adjusted.dx) : '',
      as ? csvNum(as.adjusted.dy) : '',
      as ? csvNum(as.adjustedLength) : '',
      as ? csvNum(as.adjustedBearing) : '',
    ];
    lines.push(row.map(csvCell).join(','));
  });

  // 末尾附汇总行，方便纸质/Excel 复核“重新加出终点”
  const sumDx = adjustment.segments.reduce((s, x) => s + x.adjusted.dx, 0);
  const sumDy = adjustment.segments.reduce((s, x) => s + x.adjusted.dy, 0);
  lines.push(
    ['', '', '汇总：修正后终点', '', '', '', '', '', '', '', '', csvNum(model.measuredSum.dx), csvNum(model.measuredSum.dy), '', methodLabel, '', '', '', csvNum(sumDx), csvNum(sumDy), '', ''].map(csvCell).join(','),
  );
  lines.push(
    ['', '', '指定闭合点', '', '', '', '', '', '', '', '', csvNum(route.target.x), csvNum(route.target.y), '', '', '', '', '', csvNum(route.target.x), csvNum(route.target.y), '', ''].map(csvCell).join(','),
  );
  lines.push(
    ['', '', '闭合差 e = 闭合点 - 重加终点', '', '', '', '', '', '', '', '', csvNum(adjustment.residual.dx), csvNum(adjustment.residual.dy), '', '', '', csvNum(adjustment.remaining.dx), csvNum(adjustment.remaining.dy), csvNum(adjustment.remaining.dx), csvNum(adjustment.remaining.dy), csvNum(adjustment.remainingMagnitude), ''].map(csvCell).join(','),
  );

  return `﻿${lines.join('\r\n')}`;
}

/** 触发浏览器下载 */
export function downloadCsv(filename: string, csvText: string): void {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** 极简 CSV 解析：支持引号、转义引号、CRLF 与 BOM */
export function parseCsvText(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function findHeader(headers: string[], aliases: string[]): number {
  const normalized = headers.map((h) => h.trim());
  for (const alias of aliases) {
    const exact = normalized.findIndex((h) => h === alias);
    if (exact >= 0) return exact;
  }
  for (const alias of aliases) {
    const partial = normalized.findIndex((h) => h.includes(alias));
    if (partial >= 0) return partial;
  }
  return -1;
}

function toNumber(s: string | undefined): number | null {
  if (s === undefined) return null;
  const t = s.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/**
 * 读回调整表：只取每行的“修正后 dx/dy”位移，按表中行顺序从起点重新累加，
 * 得到修正后的终点并与指定基点比较。允许用户在 Excel 里改过位移后再读回。
 */
export function readAdjustmentCsv(
  fileName: string,
  text: string,
  route: RouteRecord,
): ImportedTable {
  const warnings: string[] = [];
  const rows2d = parseCsvText(text);
  if (rows2d.length === 0) {
    throw new Error('文件是空的，没有解析到任何 CSV 行。');
  }
  const headers = rows2d[0];
  const dxCol = findHeader(headers, ADJ_DX_HEADERS);
  const dyCol = findHeader(headers, ADJ_DY_HEADERS);
  const idCol = findHeader(headers, ID_HEADERS);
  const idxCol = findHeader(headers, INDEX_HEADERS);
  const nameCol = findHeader(headers, NAME_HEADERS);

  if (dxCol < 0 || dyCol < 0) {
    throw new Error(
      '表头里找不到“修正后dx(m)/修正后dy(m)”位移列。请使用本应用导出的逐段调整表（或保留同名表头）。',
    );
  }

  const rawRows = rows2d.slice(1);
  const byId = new Map(route.segments.map((s) => [s.id, s]));
  const importedRows: ImportedRow[] = [];
  let matched = 0;
  let dataCount = 0;

  rawRows.forEach((cells, lineNo) => {
    // 跳过导出文件末尾的汇总行（段号为空且段名是汇总字样）
    const nameCell = nameCol >= 0 ? (cells[nameCol] ?? '').trim() : '';
    if (nameCell.includes('汇总') || nameCell.includes('闭合差') || nameCell.includes('闭合点')) return;
    const dx = toNumber(cells[dxCol]);
    const dy = toNumber(cells[dyCol]);
    if (dx === null || dy === null) return; // 非数据行 / 空位移
    dataCount += 1;

    let seg: RouteRecord['segments'][number] | undefined;
    const idCell = idCol >= 0 ? (cells[idCol] ?? '').trim() : '';
    if (idCell && byId.has(idCell)) seg = byId.get(idCell);
    if (!seg && idxCol >= 0) {
      const no = toNumber(cells[idxCol]);
      if (no !== null && no >= 1 && no <= route.segments.length) {
        seg = route.segments[Math.round(no) - 1];
      }
    }
    if (!seg && nameCell) {
      seg = route.segments.find((s) => s.name === nameCell);
    }

    if (seg) matched += 1;
    else warnings.push(`第 ${lineNo + 2} 行未匹配到当前路线的段，位移仍参与重加但不画到段上。`);

    importedRows.push({
      segmentId: seg?.id ?? (idCell || `row-${dataCount}`),
      segmentName: seg?.name ?? (nameCell || `第 ${dataCount} 行`),
      dx,
      dy,
    });
  });

  if (importedRows.length === 0) {
    throw new Error('找到了位移列，但没有读到任何有效的 dx/dy 数据行。');
  }
  if (matched < route.segments.length) {
    warnings.push(`匹配到 ${matched}/${route.segments.length} 个当前记录段；按表中 ${importedRows.length} 行位移顺序重加。`);
  }

  const rebuilt = importedRows.reduce<Point>(
    (p, r) => addPoint(p, { dx: r.dx, dy: r.dy }),
    { ...route.origin },
  );
  const residual = { dx: route.target.x - rebuilt.x, dy: route.target.y - rebuilt.y };
  const mag = lengthOf(residual);

  return {
    fileName,
    importedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    rows: importedRows,
    rebuiltEndpoint: rebuilt,
    residual,
    residualMagnitude: mag,
    matchedCount: matched,
    rowCount: importedRows.length,
    warnings,
  };
}
