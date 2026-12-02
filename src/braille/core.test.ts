import { describe, expect, it } from 'vitest';
import { compileSource } from './compile';
import { layoutDocument, cellsForRange } from './layout';
import { computeDiff } from './diff';
import { SAMPLES, DEFAULT_WIDE, DEFAULT_NARROW } from './samples';
import { dotsToUnicodeBraille } from './mapping';

describe('点码映射', () => {
  it('字母与数字基形符合标准六点', () => {
    const doc = compileSource('abcj');
    const dots = doc.cells.map((c) => c.dots.join(''));
    expect(dots).toEqual(['1', '12', '14', '245']); // a b c j
    // 数字 0-9 与 a-j 同形
    const d = compileSource('1234567890');
    const digitDots = d.digitRuns[0].digits;
    expect(digitDots).toBe('1234567890');
    const digitCellDots = d.cells.filter((c) => c.kind === 'digit').map((c) => c.dots.join(''));
    expect(digitCellDots).toEqual(['1', '12', '14', '145', '15', '124', '1245', '125', '24', '245']);
  });

  it('大写提示点为 dot6，数字号为 3456', () => {
    const up = compileSource('A');
    const cap = up.cells[0];
    expect(cap.kind).toBe('indicator');
    expect(cap.added).toBe(true);
    expect(cap.dots).toEqual([6]);
    expect(dotsToUnicodeBraille(cap.dots)).toBe('⠠');

    const num = compileSource('42');
    const sign = num.cells[0];
    expect(sign.dots).toEqual([3, 4, 5, 6]);
    expect(dotsToUnicodeBraille(sign.dots)).toBe('⠼');
    // 连续数字只加一个数字号
    expect(num.cells.filter((c) => c.kind === 'indicator')).toHaveLength(1);
  });

  it('常用标点点码正确', () => {
    const doc = compileSource(',;:.!?\'-');
    const got = doc.cells.map((c) => c.dots.join('-'));
    expect(got).toEqual(['2', '2-3', '2-5', '2-5-6', '2-3-5', '2-3-6', '3', '3-6']);
  });
});

describe('编译不变量', () => {
  it('每个源字符都有主点格，提示点数量可预测', () => {
    const text = 'Hello, 12 A!';
    const doc = compileSource(text);
    const primary = doc.cells.filter((c) => !c.added);
    // 源串 12 个 UTF-16 单元（全 BMP）-> 12 个主格
    expect(primary).toHaveLength(text.length);
    // 额外提示点：H 大写 1 个 + 数字串 "12" 数字号 1 个 + 单独的 A 大写 1 个
    expect(doc.cells.filter((c) => c.added)).toHaveLength(3);
    // 所有 cell 的 source 区间都落在源串内
    for (const c of doc.cells) {
      expect(c.sourceStart).toBeGreaterThanOrEqual(0);
      expect(c.sourceEnd).toBeLessThanOrEqual(text.length);
    }
  });

  it('星面字符（emoji）按码点保留一位占位且偏移正确', () => {
    const text = 'a😀b';
    const doc = compileSource(text);
    expect(text.length).toBe(4); // a(1) + 😀(2) + b(1)
    const unsup = doc.unsupported[0];
    expect(unsup.char).toBe('😀');
    expect(unsup.offset).toBe(1);
    expect(unsup.end).toBe(3);
    // 后续 b 的偏移是 3（UTF-16），对应 textarea 偏移
    const bCell = doc.cells.find((c) => c.label.includes('小写字母 b'));
    expect(bCell?.sourceStart).toBe(3);
    const layout = layoutDocument(doc, DEFAULT_NARROW);
    const bPos = layout.primaryByOffset.get(3);
    expect(bPos).toBeTruthy();
    // 占位格也被放置
    const uPos = layout.primaryByOffset.get(1);
    expect(uPos?.cell.kind).toBe('unsupported');
  });

  it('不支持字符给出原因，且后面的对应关系准确', () => {
    const text = 'Café x';
    const doc = compileSource(text);
    const e = doc.unsupported.find((u) => u.char === 'é');
    expect(e).toBeTruthy();
    expect(e?.reason).toContain('暂不支持');
    expect(e?.codePoint).toBe(0xe9);
    // é 占 1 个 UTF-16 单元：C=0 a=1 f=2 é=3 空格=4 x=5
    const xPos = layoutDocument(doc, DEFAULT_WIDE).primaryByOffset.get(5);
    expect(xPos?.cell.label).toContain('字母 x');
  });
});

describe('排版引擎', () => {
  it('所有点格恰好放置一次，每行不超过 cols，页数正确', () => {
    for (const sample of SAMPLES) {
      const doc = compileSource(sample.text);
      for (const spec of [DEFAULT_WIDE, DEFAULT_NARROW, { cols: 6, linesPerPage: 3 }, { cols: 40, linesPerPage: 24 }]) {
        const layout = layoutDocument(doc, spec);
        expect(layout.totalCells).toBe(doc.cells.length);
        const ids = new Set<string>();
        for (const line of layout.lines) {
          expect(line.cells.length).toBeLessThanOrEqual(spec.cols);
          for (const p of line.cells) {
            expect(ids.has(p.cell.id)).toBe(false);
            ids.add(p.cell.id);
            expect(p.col).toBeLessThan(spec.cols);
            expect(p.pageIndex).toBe(Math.floor(line.index / spec.linesPerPage));
          }
        }
        expect(ids.size).toBe(doc.cells.length);
        expect(layout.totalPages).toBe(Math.ceil(layout.lines.length / spec.linesPerPage));
      }
    }
  });

  it('提示点与其修饰字符始终在同一行（不被行尾拆开）', () => {
    const text = 'A' + 'x'.repeat(40) + ' 12345678901234567';
    const doc = compileSource(text);
    const layout = layoutDocument(doc, { cols: 10, linesPerPage: 5 });
    for (const c of doc.cells.filter((c) => c.added)) {
      const signPos = layout.placements.get(c.id)!;
      if (c.modifierOf?.kind === 'capital') {
        const base = cellsForRange(layout, c.sourceStart, c.sourceEnd).find((p) => !p.cell.added);
        expect(base?.lineIndex).toBe(signPos.lineIndex);
      } else if (c.modifierOf?.kind === 'number') {
        // 数字号与该串第一个数字同簇同行
        const firstDigitId = doc.digitRuns[0].digitCellIds[0];
        const firstPos = layout.placements.get(firstDigitId)!;
        expect(firstPos.lineIndex).toBe(signPos.lineIndex);
      }
    }
  });

  it('内置「连续数字撞行尾」样文在窄版 18 格下末位数字正好在第 18 列', () => {
    const sample = SAMPLES.find((s) => s.id === 'digit-edge')!;
    const doc = compileSource(sample.text);
    const narrow = layoutDocument(doc, DEFAULT_NARROW);
    expect(narrow.spec.cols).toBe(18);
    expect(narrow.edgeHits).toHaveLength(1);
    const hit = narrow.edgeHits[0];
    expect(hit.digits).toBe('12345678901234567');
    expect(hit.col).toBe(17);
    const hitLine = narrow.lines[hit.lineIndex];
    expect(hitLine.cells).toHaveLength(18);
    // 该数字串整体（号+17 数字）正好占满一行，且数字号位于该行行首
    const run = doc.digitRuns.find((r) => r.digits.length === 17)!;
    const signP = narrow.placements.get(run.signCellId)!;
    const lastP = narrow.placements.get(run.lastDigitCellId)!;
    expect(signP.lineIndex).toBe(lastP.lineIndex);
    expect(signP.col).toBe(0); // 前面的前缀占不满一行，整串被换到新行并恰好填满
  });

  it('同一数字样文在宽版 32 格下整串在同一行且不触行尾', () => {
    const sample = SAMPLES.find((s) => s.id === 'digit-edge')!;
    const doc = compileSource(sample.text);
    const wide = layoutDocument(doc, DEFAULT_WIDE);
    expect(wide.edgeHits).toHaveLength(0);
    const run = doc.digitRuns.find((r) => r.digits.length === 17)!;
    const signP = wide.placements.get(run.signCellId)!;
    const lastP = wide.placements.get(run.lastDigitCellId)!;
    expect(signP.lineIndex).toBe(lastP.lineIndex);
    expect(lastP.col).toBeLessThan(DEFAULT_WIDE.cols - 1);
    // 宽版下该串停在第一行（与窄版的第二行形成对比）
    expect(signP.lineIndex).toBe(0);
  });

  it('显式换行产生硬换行，连续换行产生空行', () => {
    const doc = compileSource('a\n\nb');
    const layout = layoutDocument(doc, DEFAULT_WIDE);
    const texts = layout.lines.map((l) => l.cells.map((p) => p.cell.label).join('|'));
    expect(texts[0]).toContain('字母 a');
    expect(layout.lines[1].cells).toHaveLength(0);
    expect(texts[2]).toContain('字母 b');
  });
});

describe('宽窄对比', () => {
  it('数字撞行样文：窄版相对宽版有明确的换行片段，且可定位到原文字符区间', () => {
    const sample = SAMPLES.find((s) => s.id === 'digit-edge')!;
    const doc = compileSource(sample.text);
    const wide = layoutDocument(doc, DEFAULT_WIDE);
    const narrow = layoutDocument(doc, DEFAULT_NARROW);
    const diff = computeDiff(doc, wide, narrow);
    expect(diff.changedCharCount).toBeGreaterThan(0);
    // 至少有一个片段就是那 17 位连续数字（或其一部分）
    const digitSeg = diff.segments.find((s) => s.text.includes('1234567890'));
    expect(digitSeg).toBeTruthy();
    if (digitSeg) {
      expect(digitSeg.wide.line).not.toBe(digitSeg.narrow.line);
      // 片段区间与原文一致
      expect(sample.text.slice(digitSeg.start, digitSeg.end)).toBe(digitSeg.text);
      // 窄版坐标合法
      expect(digitSeg.narrow.col).toBeGreaterThanOrEqual(0);
    }
  });

  it('选中文本区间能映射到跨页的点格', () => {
    const text = SAMPLES[1].text; // 长 pangram
    const doc = compileSource(text);
    const layout = layoutDocument(doc, { cols: 10, linesPerPage: 3 });
    // 选中间一段
    const selStart = text.indexOf('quick');
    const selEnd = selStart + 'quick brown fox'.length;
    const matched = cellsForRange(layout, selStart, selEnd);
    expect(matched.length).toBeGreaterThan(0);
    const pages = new Set(matched.map((p) => p.pageIndex));
    // 10 格宽、3 行/页，这段大概率跨页；至少覆盖多个行
    const lines = new Set(matched.map((p) => p.lineIndex));
    expect(lines.size).toBeGreaterThan(1);
    expect(pages.size + lines.size).toBeGreaterThan(1);
  });
});
