import type { Correction, OverridableField, SheetState, SheetTemplate } from './types';
import { analyze, formatQty } from './model';

export const EXPORT_BOM = '﻿';

function csvEscape(value: string | number): string {
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function csvLine(cells: (string | number)[]): string {
  return cells.map(csvEscape).join(',');
}

const OVERRIDE_EXPORT_FIELDS: OverridableField[] = ['paper', 'spec', 'color', 'remark'];

/** 导出文本把明细、更正、合计放在同一份清单里，便于导出后独立复核。 */
export function buildExport(
  state: SheetState,
  template: SheetTemplate,
  exportedAt: string,
): string {
  const analysis = analyze(state, template);
  const filter = state.filter;
  const lines: string[] = [];
  lines.push('# 印刷批次交接单');
  lines.push(csvLine(['# 版式', 'v1']));
  lines.push(csvLine(['# 模板', template.id, template.title]));
  lines.push(csvLine(['# 单据号', template.sheetNo]));
  lines.push(csvLine(['# 单据日期', template.sheetDate]));
  lines.push(csvLine(['# 导出时间', exportedAt]));
  lines.push(csvLine(['# 当前排序', state.sort]));
  lines.push(
    csvLine([
      '# 当前筛选',
      `批次=${filter.batchId}`,
      `搜索=${filter.text}`,
      `仅更正=${filter.onlyCorrected ? '是' : '否'}`,
      `仅负数=${filter.onlyNegative ? '是' : '否'}`,
    ]),
  );
  lines.push(csvLine(['# 明细范围', '全部行（不受当前排序与筛选影响）']));
  lines.push('');

  lines.push('[明细]');
  lines.push(csvLine(['行号', '批次', '客户', '印件', '纸张', '规格', '色数', '数量', '备注']));
  for (const base of state.rows) {
    const row = analysis.effectiveById.get(base.id) ?? base;
    const batch = template.batches.find((item) => item.id === base.batchId);
    lines.push(
      csvLine([
        base.lineNo,
        batch?.code ?? base.batchId,
        batch?.customer ?? '',
        row.jobName,
        row.paper,
        row.spec,
        row.color,
        row.qty,
        row.remark,
      ]),
    );
  }
  lines.push('');

  lines.push('[更正]');
  lines.push(
    csvLine(['批次', '来源', '差额', '纸张', '规格', '色数', '备注', '登记时间']),
  );
  for (const correction of state.corrections) {
    lines.push(
      csvLine([
        template.batches.find((batch) => batch.id === correction.batchId)?.code ??
          correction.batchId,
        correction.source,
        correction.qtyDelta,
        correction.overrides.paper ?? '',
        correction.overrides.spec ?? '',
        correction.overrides.color ?? '',
        correction.overrides.remark ?? '',
        correction.createdAt,
      ]),
    );
  }
  lines.push('');

  lines.push('[合计]');
  lines.push(csvLine(['批次', '客户', '行数', '原数量', '差额', '合计']));
  for (const summary of analysis.summaries) {
    lines.push(
      csvLine([
        summary.code,
        summary.customer,
        summary.rowCount,
        summary.baseQty,
        summary.deltaQty,
        summary.netQty,
      ]),
    );
  }
  lines.push(
    csvLine([
      '总计',
      '',
      state.rows.length,
      analysis.grandBase,
      analysis.grandDelta,
      analysis.grandNet,
    ]),
  );
  lines.push('');
  lines.push('[合计复核]');
  lines.push(csvLine(['原数量', analysis.grandBase]));
  lines.push(csvLine(['差额', analysis.grandDelta]));
  lines.push(csvLine(['合计', analysis.grandNet]));
  return `${EXPORT_BOM}${lines.join('\n')}\n`;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        current += char;
      }
    } else if (char === '"' && current === '') {
      quoted = true;
    } else if (char === ',') {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

interface ParsedExport {
  rows: { lineNo: number; code: string; qty: number }[];
  corrections: { code: string; delta: number }[];
  totals: { code: string; base: number; delta: number; net: number }[];
  grand: { base: number; delta: number; net: number } | null;
  reviewGrand: { base: number; delta: number; net: number } | null;
  templateId: string | null;
}

export function parseExport(text: string): ParsedExport {
  const clean = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = clean.split('\n');
  const result: ParsedExport = {
    rows: [],
    corrections: [],
    totals: [],
    grand: null,
    reviewGrand: null,
    templateId: null,
  };
  let section = '';
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    const startsSection = /^\[(.+)\]$/.exec(line);
    if (startsSection) {
      section = startsSection[1];
      continue;
    }
    if (line.startsWith('#')) {
      const cells = parseCsvLine(line);
      if (cells[0] === '# 模板') result.templateId = cells[1] ?? null;
      continue;
    }
    const cells = parseCsvLine(line);
    if (section === '明细') {
      const lineNo = Number(cells[0]);
      if (!Number.isFinite(lineNo)) continue;
      result.rows.push({ lineNo, code: cells[1] ?? '', qty: Number(cells[7]) });
    } else if (section === '更正') {
      if (cells[0] === '批次') continue;
      result.corrections.push({ code: cells[0] ?? '', delta: Number(cells[2]) || 0 });
    } else if (section === '合计') {
      if (cells[0] === '批次') continue;
      if (cells[0] === '总计') {
        result.grand = {
          base: Number(cells[3]),
          delta: Number(cells[4]),
          net: Number(cells[5]),
        };
      } else {
        result.totals.push({
          code: cells[0] ?? '',
          base: Number(cells[3]),
          delta: Number(cells[4]),
          net: Number(cells[5]),
        });
      }
    } else if (section === '合计复核') {
      const current = result.reviewGrand ?? { base: 0, delta: 0, net: 0 };
      if (cells[0] === '原数量') current.base = Number(cells[1]);
      else if (cells[0] === '差额') current.delta = Number(cells[1]);
      else if (cells[0] === '合计') current.net = Number(cells[1]);
      result.reviewGrand = current;
    }
  }
  return result;
}

export interface ExportCheck {
  label: string;
  expected: string;
  actual: string;
  ok: boolean;
}

export interface ExportVerification {
  ok: boolean;
  checks: ExportCheck[];
  fatal: string | null;
}

/** 用导出的清单自身重算合计，再与当前界面合计比对。 */
export function verifyExport(
  text: string,
  state: SheetState,
  template: SheetTemplate,
): ExportVerification {
  const parsed = parseExport(text);
  if (parsed.rows.length === 0) {
    return { ok: false, checks: [], fatal: '没有读到 [明细] 区块，请确认文件是导出清单。' };
  }
  if (parsed.templateId && parsed.templateId !== template.id) {
    return {
      ok: false,
      checks: [],
      fatal: `清单属于模板 ${parsed.templateId}，当前模板为 ${template.id}。`,
    };
  }

  const analysis = analyze(state, template);
  const checks: ExportCheck[] = [];
  const codeByBatch = new Map(template.batches.map((batch) => [batch.id, batch.code]));
  const summaryByCode = new Map(analysis.summaries.map((summary) => [summary.code, summary]));

  const detailSum = parsed.rows.reduce((sum, row) => sum + row.qty, 0);
  checks.push({
    label: '明细数量总和',
    expected: formatQty(analysis.grandBase),
    actual: formatQty(detailSum),
    ok: detailSum === analysis.grandBase,
  });

  const correctionSum = parsed.corrections.reduce((sum, item) => sum + item.delta, 0);
  checks.push({
    label: '更正差额总和',
    expected: formatQty(analysis.grandDelta),
    actual: formatQty(correctionSum),
    ok: correctionSum === analysis.grandDelta,
  });

  checks.push({
    label: '清单总计',
    expected: formatQty(analysis.grandNet),
    actual: formatQty(detailSum + correctionSum),
    ok: detailSum + correctionSum === analysis.grandNet,
  });

  if (parsed.reviewGrand) {
    const review = parsed.reviewGrand;
    checks.push({
      label: '导出自检区（原数量 + 差额 = 合计）',
      expected: `${formatQty(review.base)} + ${formatQty(review.delta)}`,
      actual: formatQty(review.net),
      ok: review.base + review.delta === review.net,
    });
    checks.push({
      label: '导出自检区 vs 重算',
      expected: formatQty(analysis.grandNet),
      actual: formatQty(review.net),
      ok: review.net === analysis.grandNet,
    });
  }

  if (parsed.grand) {
    checks.push({
      label: '导出内合计行（合计 = 原数量 + 差额）',
      expected: `${formatQty(parsed.grand.base)} + ${formatQty(parsed.grand.delta)}`,
      actual: formatQty(parsed.grand.net),
      ok: parsed.grand.base + parsed.grand.delta === parsed.grand.net,
    });
    checks.push({
      label: '导出内合计行 vs 重算',
      expected: formatQty(analysis.grandNet),
      actual: formatQty(parsed.grand.net),
      ok: parsed.grand.net === analysis.grandNet,
    });
    if (parsed.reviewGrand) {
      checks.push({
        label: '导出内合计行 vs 自检区',
        expected: formatQty(parsed.reviewGrand.net),
        actual: formatQty(parsed.grand.net),
        ok: parsed.reviewGrand.net === parsed.grand.net,
      });
    }
  }

  for (const code of codeByBatch.values()) {
    const summary = summaryByCode.get(code);
    if (!summary) continue;
    const parsedTotal = parsed.totals.find((item) => item.code === code);
    if (!parsedTotal) continue;
    const baseFromDetail = parsed.rows
      .filter((row) => row.code === code)
      .reduce((sum, row) => sum + row.qty, 0);
    checks.push({
      label: `${code} 明细合计`,
      expected: formatQty(summary.baseQty),
      actual: formatQty(baseFromDetail),
      ok: baseFromDetail === summary.baseQty,
    });
    checks.push({
      label: `${code} 清单合计`,
      expected: `${formatQty(parsedTotal.base)} + ${formatQty(parsedTotal.delta)}`,
      actual: `${formatQty(parsedTotal.net)}（界面 ${formatQty(summary.netQty)}）`,
      ok:
        parsedTotal.base + parsedTotal.delta === parsedTotal.net &&
        parsedTotal.net === summary.netQty,
    });
  }

  return { ok: checks.every((check) => check.ok), checks, fatal: null };
}

export function correctionSummaryLine(correction: Correction, template: SheetTemplate): string {
  const code =
    template.batches.find((batch) => batch.id === correction.batchId)?.code ?? correction.batchId;
  const parts = OVERRIDE_EXPORT_FIELDS.filter(
    (field) => correction.overrides[field] !== undefined,
  ).map((field) => `${field}=${correction.overrides[field]}`);
  if (correction.qtyDelta !== 0) parts.push(`差额=${correction.qtyDelta}`);
  return `${code} · ${correction.source} · ${parts.join('，') || '无字段变化'}`;
}
