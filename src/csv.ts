import type {
  ColumnCompare,
  ColumnId,
  ColState,
  GridConfig,
  ModeId,
  Sample,
  ColumnMetrics,
} from './types';
import { statusOf } from './grid';

const COL_LABEL: Record<ColumnId, string> = { left: '左栏', right: '右栏' };
const KIND_LABEL: Record<string, string> = {
  kicker: '眉题',
  title: '标题',
  note: '说明小字',
  body: '正文',
  image: '占位图',
  caption: '图注',
};
const MODE_LABEL: Record<ModeId, string> = { screen: '普通屏幕宽度', print: '打印宽度(A4双栏)' };

function csvCell(v: string | number): string {
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export interface CsvInput {
  sample: Sample;
  mode: ModeId;
  grid: GridConfig;
  cols: Record<ColumnId, ColState>;
  metrics: Record<ColumnId, ColumnMetrics | null>;
  compares: Record<ColumnId, ColumnCompare | null>;
}

export function buildChecklistCsv(input: CsvInput): string {
  const { sample, mode, grid, cols, metrics, compares } = input;
  const headers = [
    '样稿',
    '校样宽度',
    '栏位',
    '栏网格起点微调(px)',
    '区块ID',
    '区块类型',
    '区块内行号',
    '行起始字符',
    '行文本摘录',
    '基线Y(px,相对栏纸顶)',
    '最近网格Y(px)',
    '网格序号',
    '基线偏移Δ(px,正=偏下)',
    '绝对偏移(px)',
    '判定',
    '变动前Δ(px)',
    'Δ变化(px)',
    '试排行距(px)',
    '试排段前补白(px)',
  ];
  const rows: string[][] = [headers];

  (['left', 'right'] as ColumnId[]).forEach((col) => {
    const m = metrics[col];
    const cmp = compares[col];
    const cmpByKey = new Map((cmp?.rows ?? []).map((r) => [r.key, r]));
    const snapByBlock = cols[col].snap?.overrides ?? {};
    if (!m) return;
    // 按区块顺序、行号输出
    for (const b of m.blocks) {
      const snap = snapByBlock[b.id];
      if (b.lines.length === 0) {
        rows.push([
          sample.name,
          MODE_LABEL[mode],
          COL_LABEL[col],
          cols[col].originShift,
          b.id,
          KIND_LABEL[b.kind] ?? b.kind,
          '',
          '',
          b.kind === 'image' ? `[占位图 ${sample.columns[col].blocks.find((x) => x.id === b.id)?.image?.label ?? ''}]` : '',
          b.top.toFixed(1),
          '',
          '',
          '',
          '',
          b.kind === 'image' ? '占位图' : '',
          '',
          '',
          '',
          snap?.pitchPx ?? '',
          snap?.padBeforePx ?? '',
        ].map(csvCell));
        continue;
      }
      for (const l of b.lines) {
        const cr = cmpByKey.get(l.key);
        const h = cr?.afterHit;
        const bh = cr?.beforeHit;
        const status = h ? statusOf(h) : 'ok';
        const statusLabel = status === 'ok' ? '对齐' : status === 'warn' ? '轻微偏移' : '明显脱节';
        rows.push(
          [
            sample.name,
            MODE_LABEL[mode],
            COL_LABEL[col],
            cols[col].originShift,
            b.id,
            KIND_LABEL[b.kind] ?? b.kind,
            l.lineIndex + 1,
            l.charStart,
            l.text.slice(0, 60),
            l.baselineY.toFixed(2),
            h ? h.gridY.toFixed(2) : '',
            h ? h.k : '',
            h ? h.delta.toFixed(2) : '',
            h ? Math.abs(h.delta).toFixed(2) : '',
            statusLabel,
            bh ? bh.delta.toFixed(2) : '',
            h && bh ? (h.delta - bh.delta).toFixed(2) : '',
            snap?.pitchPx ?? '',
            snap?.padBeforePx ?? '',
          ].map(csvCell),
        );
      }
    }
  });

  return rows.map((r) => r.join(',')).join('\r\n');
}

export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([`﻿${content}`], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export function checklistFilename(sampleId: string, mode: ModeId): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  return `基线偏移检查表_${sampleId}_${mode}_${stamp}.csv`;
}
