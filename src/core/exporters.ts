// 导出: 逐点归属清单 CSV、每格计数 CSV、文件下载、SVG -> PNG 光栅化。
// 全部在浏览器本地完成, 无网络请求。

import type { CountResult } from './types';
import { buildGridSvg } from './exportSvg';

function csvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadTextFile(filename: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  // BOM 让 Excel 正确识别 UTF-8 中文。
  const blob = new Blob([`﻿${text}`], { type: mime }); // eslint-disable-line no-irregular-whitespace
  downloadBlob(blob, filename);
}

function boundaryChinese(b: CountResult['assignments'][number]['boundary']): string {
  switch (b) {
    case 'interior':
      return '格内';
    case 'vertical-line':
      return '压内部公共竖线';
    case 'horizontal-line':
      return '压内部公共横线';
    case 'corner':
      return '压内部公共角';
    case 'outer-line':
      return '压网格外框线/交点';
    case 'outer-corner':
      return '压网格外框角';
    case 'outside-grid':
      return '网格覆盖外';
  }
}

function frameChinese(f: CountResult['assignments'][number]['frameRelation']): string {
  switch (f) {
    case 'inside':
      return '框内(不碰框线)';
    case 'frame-line':
      return '圆心压样片外框线';
    case 'crosses-frame':
      return '圆跨/压样片外框';
    case 'outside':
      return '圆心在样片框外';
  }
}

function statusChinese(s: CountResult['assignments'][number]['cellStatus']): string {
  if (s === 'excluded') return '未观察(勾除)';
  if (s === 'out-of-range') return '超出范围';
  if (s === 'observed') return '已观察';
  return '—';
}

/** 逐点归属清单: 每枚点一行, 含两种口径的归属线索与规则原文, 可据此重算每格数字。 */
export function buildAttributionCsv(result: CountResult): string {
  const header = [
    '点编号',
    '样片X',
    '样片Y',
    '点半径',
    '样片外框关系',
    '网格局部U',
    '网格局部V',
    '圆心边界类型',
    '圆心口径-归属列(1基)',
    '圆心口径-归属行(1基)',
    '圆心口径-格号(列0基,行0基)',
    '圆心归属规则',
    '当前计数口径',
    '当前口径是否计入',
    '当前口径-计入列(1基)',
    '当前口径-计入行(1基)',
    '当前口径-计入格号',
    '整圆口径未计入原因',
    '归属格状态',
    '双压标记(样片外框x格线)',
  ];
  const rows = result.assignments.map((a) => [
    a.point.id,
    a.point.x,
    a.point.y,
    a.point.r,
    frameChinese(a.frameRelation),
    a.u.toFixed(3),
    a.v.toFixed(3),
    boundaryChinese(a.boundary),
    a.centerCell ? a.centerCell.col + 1 : '',
    a.centerCell ? a.centerCell.row + 1 : '',
    a.centerCell?.key ?? '网格外',
    a.rule,
    result.convention === 'center' ? '按圆心落格' : '只数整圆入格',
    a.counted ? '是' : '否',
    a.countedCell ? a.countedCell.col + 1 : '',
    a.countedCell ? a.countedCell.row + 1 : '',
    a.countedCell?.key ?? (result.convention === 'whole' ? '整圆未入格' : '网格外'),
    result.convention === 'whole' && !a.counted ? (a.wholeReason ?? '') : '',
    statusChinese(a.cellStatus),
    a.dualBoundary ? '是' : '否',
  ]);
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

/** 每格计数表(附加导出): 格号/状态/计数/点编号。 */
export function buildCellCountsCsv(result: CountResult): string {
  const header = ['列(1基)', '行(1基)', '格号(列0基,行0基)', '状态', '计数', '计入点编号(分号分隔)'];
  const rows = [...result.cells.values()].map((c) => [
    c.col + 1,
    c.row + 1,
    c.key,
    c.status === 'excluded' ? '未观察' : c.status === 'out-of-range' ? '超出范围' : '已观察',
    c.status === 'observed' ? c.count : '',
    c.pointIds.join(';'),
  ]);
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

function fileBase(sampleId: string, convention: string): string {
  const c = convention === 'center' ? '圆心口径' : '整圆口径';
  return `圆点格图_${sampleId}_${c}`;
}

export function exportGridSvgFile(sample: Parameters<typeof buildGridSvg>[0], result: CountResult): void {
  const { svg } = buildGridSvg(sample, result);
  downloadTextFile(`${fileBase(sample.id, result.convention)}.svg`, svg, 'image/svg+xml;charset=utf-8');
}

export function exportAttributionCsvFile(result: CountResult, sampleId: string): void {
  downloadTextFile(`逐点归属清单_${sampleId}_${result.convention}.csv`, buildAttributionCsv(result), 'text/csv;charset=utf-8');
}

export function exportCellCountsCsvFile(result: CountResult, sampleId: string): void {
  downloadTextFile(`每格计数表_${sampleId}_${result.convention}.csv`, buildCellCountsCsv(result), 'text/csv;charset=utf-8');
}

/** 把格图 SVG 栅格化为 2x PNG 并下载(全程本地 canvas)。 */
export async function exportGridPngFile(sample: Parameters<typeof buildGridSvg>[0], result: CountResult): Promise<void> {
  const { svg, width, height } = buildGridSvg(sample, result);
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('SVG 栅格化失败'));
      img.src = url;
    });
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d 不可用');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG 编码失败');
    downloadBlob(blob, `${fileBase(sample.id, result.convention)}.png`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
