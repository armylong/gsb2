/**
 * 编译器：原文（UTF-16 字符串，与 textarea selection 偏移一致）
 *  -> CompiledDoc（点格、不可拆簇、排版块、不支持字符清单、数字串信息）。
 *
 * 关键不变量：
 *  1. 每个原文字符（含不支持字符、空格）都恰好产生一个「主点格」，
 *     因此后续字符的偏移与对应关系永远不错位；
 *  2. 提示点（大写点 / 数字号）是程序添加的额外点格，marked added=true，
 *     并通过 modifierOf 指回它修饰的原文区间；
 *  3. 提示点与被修饰的第一个字符组成不可拆簇，排版时不会被行尾拆开。
 */
import {
  CAPITAL_SIGN,
  DIGIT_DOTS,
  LETTER_DOTS,
  NUMBER_SIGN,
  PUNCTUATION,
  describeUnsupported,
  isAsciiLetter,
} from './mapping';
import type {
  Block,
  BrailleCell,
  CompiledDoc,
  CompiledWord,
  DigitRunInfo,
  DotNumber,
  UnsupportedMark,
} from './types';

let cellSeq = 0;
function cellId(prefix: string): string {
  cellSeq += 1;
  return `cell-${prefix}-${cellSeq}`;
}

export function compileSource(source: string): CompiledDoc {
  // 重置 id 序列，保证同样输入得到稳定 id（测试与快照友好）
  cellSeq = 0;

  const cells: BrailleCell[] = [];
  const blocks: Block[] = [];
  const unsupported: UnsupportedMark[] = [];
  const digitRuns: DigitRunInfo[] = [];
  const charLengths = new Map<number, number>();

  let word: CompiledWord | null = null;

  const ensureWord = (offset: number): CompiledWord => {
    if (!word) {
      word = {
        id: `word-${cellSeq}`,
        start: offset,
        end: offset,
        cells: [],
        clusters: [],
        text: '',
      };
      blocks.push({ type: 'word', word });
    }
    return word;
  };

  const addCell = (c: BrailleCell, cluster?: BrailleCell[]): BrailleCell => {
    cells.push(c);
    const w = ensureWord(c.sourceStart);
    w.cells.push(c);
    if (cluster) {
      w.clusters.push(cluster);
      for (const cc of cluster) {
        if (cc.sourceEnd > w.end) w.end = cc.sourceEnd;
      }
    } else {
      w.clusters.push([c]);
      if (c.sourceEnd > w.end) w.end = c.sourceEnd;
    }
    w.text = source.slice(w.start, w.end);
    return c;
  };

  const makeCell = (init: Omit<BrailleCell, 'id'>, idPrefix: string): BrailleCell => ({
    id: cellId(idPrefix),
    ...init,
  });

  /** 发射一段连续数字：一个数字号 + 每个数字一个点格；号与首数字同簇 */
  const emitDigitRun = (runStart: number, runEnd: number, digits: string): void => {
    const w = ensureWord(runStart);

    const sign = makeCell(
      {
        dots: [...NUMBER_SIGN],
        kind: 'indicator',
        added: true,
        sourceStart: runStart,
        sourceEnd: runEnd,
        label: '数字提示点（数字号 ⠼ dots 3456）',
        modifierOf: { start: runStart, end: runEnd, text: digits, kind: 'number' },
      },
      'numsign',
    );
    cells.push(sign);
    w.cells.push(sign);

    const digitCells: BrailleCell[] = [];
    let off = runStart;
    for (const d of digits) {
      const dc = makeCell(
        {
          dots: [...DIGIT_DOTS[d]] as DotNumber[],
          kind: 'digit',
          added: false,
          sourceStart: off,
          sourceEnd: off + 1,
          label: `数字 ${d}（点形 ${DIGIT_DOTS[d].join('-')}）`,
        },
        'digit',
      );
      cells.push(dc);
      w.cells.push(dc);
      digitCells.push(dc);
      off += 1;
    }

    // 数字号 + 第一个数字绑成不可拆簇（提示点跟着它修饰的字符走）；
    // 其余数字各自成簇，长串在窄行里可以在数字之间拆开。
    w.clusters.push([sign, digitCells[0]]);
    for (let idx = 1; idx < digitCells.length; idx += 1) {
      w.clusters.push([digitCells[idx]]);
    }

    w.end = runEnd;
    w.text = source.slice(w.start, w.end);
    digitRuns.push({
      start: runStart,
      end: runEnd,
      digits,
      signCellId: sign.id,
      digitCellIds: digitCells.map((c) => c.id),
      lastDigitCellId: digitCells[digitCells.length - 1].id,
    });
  };

  // 预扫描连续数字串（ASCII 数字；正则下标为 UTF-16 偏移）
  const digitRunsMeta: { start: number; end: number; digits: string }[] = [];
  const digitRunByStart = new Map<number, { end: number; digits: string }>();
  const digitOffsetInRun = new Map<number, boolean>();
  const digitRe = /[0-9]+/g;
  let dm: RegExpExecArray | null;
  while ((dm = digitRe.exec(source)) !== null) {
    const meta = { start: dm.index, end: dm.index + dm[0].length, digits: dm[0] };
    digitRunsMeta.push(meta);
    digitRunByStart.set(meta.start, { end: meta.end, digits: meta.digits });
    for (let k = meta.start; k < meta.end; k += 1) digitOffsetInRun.set(k, true);
  }

  let i = 0;
  while (i < source.length) {
    const cp = source.codePointAt(i) as number;
    const ch = String.fromCodePoint(cp);
    const len = ch.length;
    charLengths.set(i, len);

    // 回车直接吞掉（\r\n 归一为 \n 处理），不产生格位
    if (ch === '\r') {
      i += len;
      continue;
    }

    if (ch === '\n') {
      word = null;
      blocks.push({ type: 'hardbreak', offset: i });
      i += len;
      continue;
    }

    if (ch === ' ') {
      word = null;
      const sp = makeCell(
        {
          dots: [],
          kind: 'space',
          added: false,
          sourceStart: i,
          sourceEnd: i + 1,
          label: '空格（空点格，占 1 格）',
        },
        'space',
      );
      cells.push(sp);
      blocks.push({ type: 'space', cell: sp });
      i += len;
      continue;
    }

    // 连续数字串起点：整串一次发射
    const run = digitRunByStart.get(i);
    if (run) {
      // 串内每个数字都是一个码点起点（ASCII 数字均为 UTF-16 单单元），
      // 必须登记 charLengths，否则对比/遍历会漏掉串中字符
      for (let k = i; k < run.end; k += 1) charLengths.set(k, 1);
      emitDigitRun(i, run.end, run.digits);
      i = run.end;
      continue;
    }
    // 数字串内部的偏移不会走到这里（i 直接跳到 run.end），防御性跳过
    if (digitOffsetInRun.has(i)) {
      i += len;
      continue;
    }

    if (isAsciiLetter(ch)) {
      const lower = ch.toLowerCase();
      if (ch >= 'A' && ch <= 'Z') {
        const cap = makeCell(
          {
            dots: [...CAPITAL_SIGN],
            kind: 'indicator',
            added: true,
            sourceStart: i,
            sourceEnd: i + 1,
            label: `大写提示点（dot 6），修饰字母 ${ch}`,
            modifierOf: { start: i, end: i + 1, text: ch, kind: 'capital' },
          },
          'capsign',
        );
        const letter = makeCell(
          {
            dots: [...LETTER_DOTS[lower]] as DotNumber[],
            kind: 'letter',
            added: false,
            sourceStart: i,
            sourceEnd: i + 1,
            label: `大写字母 ${ch}（基形 ${LETTER_DOTS[lower].join('-')} + 大写点）`,
          },
          'letter',
        );
        cells.push(cap, letter);
        const w = ensureWord(i);
        w.cells.push(cap, letter);
        w.clusters.push([cap, letter]);
        w.end = i + 1;
        w.text = source.slice(w.start, w.end);
      } else {
        const letter = makeCell(
          {
            dots: [...LETTER_DOTS[lower]] as DotNumber[],
            kind: 'letter',
            added: false,
            sourceStart: i,
            sourceEnd: i + 1,
            label: `小写字母 ${ch}（点形 ${LETTER_DOTS[lower].join('-')}）`,
          },
          'letter',
        );
        addCell(letter);
      }
      i += len;
      continue;
    }

    const punct = PUNCTUATION[ch];
    if (punct) {
      const pc = makeCell(
        {
          dots: [...punct.dots] as DotNumber[],
          kind: 'punct',
          added: false,
          sourceStart: i,
          sourceEnd: i + 1,
          label: `${punct.name}「${ch}」（点形 ${punct.dots.join('-')}）`,
        },
        'punct',
      );
      addCell(pc);
      i += len;
      continue;
    }

    // 不支持的字符：原位保留一个占位格，记录原因；后续偏移不受影响
    const info = describeUnsupported(ch, cp);
    const uc = makeCell(
      {
        dots: [],
        kind: 'unsupported',
        added: false,
        sourceStart: i,
        sourceEnd: i + len,
        label: `不支持字符「${ch}」：${info.category}`,
        unsupported: { char: ch, codePoint: cp, reason: info.reason, category: info.category },
      },
      'unsup',
    );
    addCell(uc);
    unsupported.push({ offset: i, end: i + len, char: ch, codePoint: cp, reason: info.reason, category: info.category });
    i += len;
  }

  return { source, cells, blocks, unsupported, digitRuns, charLengths };
}
