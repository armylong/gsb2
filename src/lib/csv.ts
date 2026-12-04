/**
 * 本地 CSV 结构解析器。
 *
 * 设计目标（对应需求 1 / 5）：
 * - 严格识别双引号包裹的字段，引号内的分隔符、换行（含 CRLF）、`""` 转义都不拆行；
 * - 每条逻辑记录保留 1-based 物理行范围与原稿切片，导出条目因此能对得回原稿；
 * - 真正的空白物理行单独成记录并标记 isBlankLine，绝不静默丢弃；
 * - 分隔符由调用方给定（自动猜测或手动覆盖），解析过程不修改原始文本。
 */

export interface CsvRecord {
  /** 逻辑记录序号（0-based，按出现顺序，包含空白行记录） */
  index: number;
  /** 解码后的字段值（已去掉外层引号、还原 `""`） */
  fields: string[];
  /** 起始物理行号（1-based） */
  startLine: number;
  /** 结束物理行号（1-based，引号跨行时大于 startLine） */
  endLine: number;
  startOffset: number;
  /** 记录在原稿中的结束偏移（不含行终止符） */
  endOffset: number;
  /** 原稿中该记录的精确切片（不含行终止符），用于回溯与导出 */
  raw: string;
  /** 整条记录就是一个空白物理行（raw 长度为 0） */
  isBlankLine: boolean;
  /** 记录中出现过引号 */
  hasQuotedField: boolean;
  /** 跨多个物理行（引号中的换行） */
  spansMultipleLines: boolean;
}

export interface PhysicalLineInfo {
  lineNo: number;
  /** 去掉行终止符后的物理行原文 */
  text: string;
  /** 该行归属的逻辑记录序号（空白行也归属为一条 blank 记录） */
  recordIndex: number | null;
  /** 该行属于一条跨行引号记录（续行） */
  insideQuotedRecord: boolean;
  /** 物理行去掉空白后为空 */
  isBlank: boolean;
}

export interface CsvParseResult {
  delimiter: string;
  quoteChar: string;
  hadBom: boolean;
  records: CsvRecord[];
  physicalLines: PhysicalLineInfo[];
  blankLineNumbers: number[];
  multilineRecordIndexes: number[];
}

export interface DelimiterCandidate {
  value: string;
  key: string;
  label: string;
  hint: string;
}

export const DELIMITER_CANDIDATES: DelimiterCandidate[] = [
  { value: ',', key: 'comma', label: '逗号 ,', hint: '英文逗号，最常见的 CSV' },
  { value: ';', key: 'semicolon', label: '分号 ;', hint: '英文分号，中文 Windows Excel 导出常见' },
  { value: '\t', key: 'tab', label: '制表符 Tab', hint: '从表格 / TSV 粘贴' },
  { value: '|', key: 'pipe', label: '竖线 |', hint: '管道分隔文本' },
  { value: '，', key: 'cn-comma', label: '中文逗号 ，', hint: '手工录入时可能误用' },
];

export function delimiterLabel(value: string): string {
  if (value === '\t') return 'Tab';
  const found = DELIMITER_CANDIDATES.find((c) => c.value === value);
  return found ? found.label : `自定义「${value}」`;
}

export function parseCSV(input: string, delimiter: string, quoteChar = '"'): CsvParseResult {
  let text = input;
  let hadBom = false;
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
    hadBom = true;
  }

  const records: CsvRecord[] = [];
  const n = text.length;
  let i = 0;

  let line = 1; // 当前字符所在物理行（1-based）
  let recordStartLine = 1;
  let recordStartOffset = 0;
  let fields: string[] = [];
  let field = '';
  let atFieldStart = true;
  let inQuotes = false;
  let recordHasQuote = false;

  const pushRecord = (endOffset: number, endLine: number): void => {
    fields.push(field);
    const raw = text.slice(recordStartOffset, endOffset);
    const record: CsvRecord = {
      index: records.length,
      fields,
      startLine: recordStartLine,
      endLine,
      startOffset: recordStartOffset,
      endOffset,
      raw,
      isBlankLine: raw.length === 0,
      hasQuotedField: recordHasQuote,
      spansMultipleLines: endLine > recordStartLine,
    };
    records.push(record);
  };

  const resetRecord = (nextOffset: number, nextLine: number): void => {
    recordStartOffset = nextOffset;
    recordStartLine = nextLine;
    fields = [];
    field = '';
    atFieldStart = true;
    inQuotes = false;
    recordHasQuote = false;
  };

  while (i < n) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === quoteChar) {
        if (text[i + 1] === quoteChar) {
          field += quoteChar; // 转义的引号
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      if (ch === '\n') {
        field += '\n';
        line += 1;
        i += 1;
        continue;
      }
      if (ch === '\r') {
        // 引号内的 CRLF / CR 统一还原为 \n
        field += '\n';
        if (text[i + 1] === '\n') i += 1;
        line += 1;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }

    // 引号只在字段起始位置生效；其余位置的引号按普通字符处理（对脏数据更宽容）
    if (ch === quoteChar && atFieldStart) {
      inQuotes = true;
      recordHasQuote = true;
      atFieldStart = false;
      i += 1;
      continue;
    }

    // 分隔符支持单字符（逗号/分号/Tab/竖线/中文逗号）与自定义多字符
    if (delimiter.length > 0 && text.startsWith(delimiter, i)) {
      fields.push(field);
      field = '';
      atFieldStart = true;
      i += delimiter.length;
      continue;
    }

    if (ch === '\n' || ch === '\r') {
      // 一条逻辑记录结束（行终止符不计入 raw / 字段）
      pushRecord(i, line);
      const isCrlf = ch === '\r' && text[i + 1] === '\n';
      i += isCrlf ? 2 : 1;
      line += 1;
      resetRecord(i, line);
      continue;
    }

    field += ch;
    atFieldStart = false;
    i += 1;
  }

  // 文件末尾没有行终止符：冲刷最后一条记录。
  // 若上一个字符正好是行终止符，reset 后起点等于 n 且没有任何内容，不再补空记录。
  const hasPendingContent = fields.length > 0 || field.length > 0;
  if (hasPendingContent) {
    pushRecord(n, line);
  }

  // 物理行清单（去掉文件末尾由终结符产生的虚拟空行）
  const splitLines = text.split(/\r\n|\r|\n/);
  const endsWithBreak = /\r\n$|\r$|\n$/.test(text);
  const lineTexts = endsWithBreak ? splitLines.slice(0, -1) : splitLines;

  const ownerByLine = new Map<number, { recordIndex: number; multi: boolean; startLine: number }>();
  for (const r of records) {
    for (let ln = r.startLine; ln <= r.endLine; ln += 1) {
      ownerByLine.set(ln, { recordIndex: r.index, multi: r.spansMultipleLines, startLine: r.startLine });
    }
  }

  const physicalLines: PhysicalLineInfo[] = lineTexts.map((textLine, idx) => {
    const lineNo = idx + 1;
    const owner = ownerByLine.get(lineNo);
    return {
      lineNo,
      text: textLine,
      recordIndex: owner ? owner.recordIndex : null,
      // 跨行引号记录的续行（不含记录起始行）
      insideQuotedRecord: owner ? owner.multi && lineNo > owner.startLine : false,
      isBlank: textLine.trim().length === 0,
    };
  });

  return {
    delimiter,
    quoteChar,
    hadBom,
    records,
    physicalLines,
    blankLineNumbers: records.filter((r) => r.isBlankLine).map((r) => r.startLine),
    multilineRecordIndexes: records.filter((r) => r.spansMultipleLines).map((r) => r.index),
  };
}

export interface DelimiterGuess {
  delimiter: string;
  score: number;
  /** 每个候选的评分明细，用于 UI 解释 */
  details: Array<{ delimiter: string; modeFieldCount: number; consistency: number; score: number }>;
}

function modeOf(values: number[]): number {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = 0;
  let bestCount = -1;
  for (const [v, c] of counts) {
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 猜测分隔符：用每个候选完整解析一遍，优先选择「字段数高度一致且列数 > 1」的方案，
 * 避免把整行当成一列的错误猜测。
 */
export function guessDelimiter(text: string): DelimiterGuess {
  const candidates = DELIMITER_CANDIDATES.map((c) => c.value);
  const details: DelimiterGuess['details'] = [];

  for (const d of candidates) {
    const parsed = parseCSV(text, d);
    const realRecords = parsed.records.filter((r) => !r.isBlankLine);
    const counts = realRecords.map((r) => r.fields.length);
    const modeFieldCount = modeOf(counts);
    const consistency =
      counts.length === 0 ? 0 : counts.filter((c) => c === modeFieldCount).length / counts.length;
    const occurrence = (text.match(new RegExp(escapeRegExp(d), 'g')) ?? []).length;
    // 一致性权重最高；列数给小幅加成（单列方案永远输给多列方案）；出现次数仅作微调
    const score =
      consistency * 100 + Math.min(modeFieldCount, 30) * 4 + (modeFieldCount > 1 ? 10 : 0) +
      Math.min(occurrence, 5000) * 0.002;
    details.push({ delimiter: d, modeFieldCount, consistency, score });
  }

  details.sort((a, b) => b.score - a.score);
  const best = details[0];
  return { delimiter: best?.delimiter ?? ',', score: best?.score ?? 0, details };
}

/** RFC 4180 风格的 CSV 序列化：含逗号、引号、换行（含 Tab 之外的特殊字符）的字段加引号并转义。 */
export function stringifyCSV(
  rows: Array<Record<string, string | number | null | undefined>>,
  columns: Array<{ key: string; header: string }>,
): string {
  const escapeCell = (value: string | number | null | undefined): string => {
    const s = value === null || value === undefined ? '' : String(value);
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const lines = [columns.map((c) => escapeCell(c.header)).join(',')];
  for (const row of rows) {
    lines.push(columns.map((c) => escapeCell(row[c.key])).join(','));
  }
  return lines.join('\r\n');
}

/** 触发浏览器下载（内容调用方负责加 BOM）。 */
export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function timestampSlug(date = new Date()): string {
  const p = (v: number) => String(v).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
}
