import type { Block, BlockCell } from './types';

export type { Block };

/** 逐格拼出 Block 的文本视图，供写入系统剪贴板。 */
export function blockToDelimitedText(block: Block, delimiter = '\t'): string {
  const rows: string[] = [];
  for (let r = 0; r < block.rows; r += 1) {
    const fields: string[] = [];
    for (let c = 0; c < block.cols; c += 1) {
      const cell = block.cells.find(
        (candidate) => r >= candidate.r && r < candidate.r + candidate.rows && c >= candidate.c && c < candidate.c + candidate.cols,
      );
      fields.push(cell ? (cell.text !== '' ? cell.text : cell.value !== null ? String(cell.value) : '') : '');
    }
    rows.push(fields.join(delimiter));
  }
  return rows.join('\n');
}

/**
 * 把系统剪贴板里的普通文本解析成 Block。
 * - 支持 \n / \r\n / \r
 * - 有 Tab 时按 Tab 分列（Excel/WPS 复制出的 TSV），并支持引号包裹的多行字段
 * - 没有 Tab 时，若每行逗号数量一致才按逗号/全角逗号分列，否则按单列
 * - 行尾空字段保留，以免“空值”被悄悄截短
 */
export function parseDelimitedText(text: string, forceSingleColumn = false): Block {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.trim() === '') return { rows: 0, cols: 0, cells: [] };

  const mode = detectMode(normalized, forceSingleColumn);

  const records = mode === 'tab' ? scanQuoted(normalized) : scanPlain(normalized, mode);
  while (records.length > 0) {
    const last = records[records.length - 1];
    if (last.length === 1 && last[0] === '') records.pop();
    else break;
  }
  if (records.length === 0) return { rows: 0, cols: 0, cells: [] };

  const cols = records.reduce((m, fields) => Math.max(m, fields.length), 0);
  const cells: BlockCell[] = [];
  records.forEach((fields, r) => {
    for (let c = 0; c < cols; c += 1) {
      const field = fields[c] ?? '';
      cells.push({ r, c, rows: 1, cols: 1, text: field, value: parseNumeric(field) });
    }
  });
  return { rows: records.length, cols, cells };
}

/**
 * 分列方式：Tab 优先；没有 Tab 时只有在“每行逗号数量一致且至少一个”才按逗号分列，
 * 避免把带中文逗号的整句讲义误拆成多列。
 */
function detectMode(text: string, forceSingleColumn: boolean): 'tab' | 'comma' | 'single' {
  if (forceSingleColumn) return 'single';
  if (text.includes('\t')) return 'tab';
  const lines = text.split('\n');
  const counts = lines.map((line) => (line.match(/[，,]/g) ?? []).length);
  const minimum = Math.min(...counts);
  return minimum > 0 && counts.every((count) => count === counts[0]) ? 'comma' : 'single';
}

/** TSV 扫描：引号内的 Tab 与换行都属于同一个字段，"" 表示一个字面引号。 */
function scanQuoted(text: string): string[][] {
  const records: string[][] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let atFieldStart = true;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      continue;
    }
    if (ch === '\t') {
      fields.push(field);
      field = '';
      atFieldStart = true;
      continue;
    }
    if (ch === '\n') {
      fields.push(field);
      records.push(fields);
      fields = [];
      field = '';
      atFieldStart = true;
      continue;
    }
    field += ch;
    atFieldStart = false;
  }
  fields.push(field);
  records.push(fields);
  return records;
}

/** 逗号/单列扫描：纯文本里的引号按普通字符处理，逗号一律分列。 */
function scanPlain(text: string, mode: 'comma' | 'single'): string[][] {
  const records: string[][] = [];
  for (const line of text.split('\n')) {
    records.push(mode === 'single' ? [line] : line.split(/[，,]/));
  }
  return records;
}

/** 纯文本里的数字保留数值语义，但原始字符串仍进 text，保证预览不丢东西。 */
function parseNumeric(field: string): number | null {
  const trimmed = field.trim();
  if (trimmed === '') return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return null;
}

/** 粘贴时的格式简化：所有合并块摊平成 1×1，文字/数值全部保留。 */
export function simplifyBlock(block: Block): { block: Block; flattened: number } {
  const cells: BlockCell[] = block.cells.map((cell) => ({ ...cell, rows: 1, cols: 1 }));
  const flattened = block.cells.reduce((sum, cell) => sum + (cell.rows > 1 || cell.cols > 1 ? 1 : 0), 0);
  return { block: { rows: block.rows, cols: block.cols, cells }, flattened };
}
