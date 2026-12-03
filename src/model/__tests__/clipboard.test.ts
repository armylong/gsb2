import { describe, expect, it } from 'vitest';
import { blockToDelimitedText, parseDelimitedText, simplifyBlock } from '../clipboard';
import { demoBlockPayload } from '../fixtures';

describe('parseDelimitedText', () => {
  it('parses tab-separated text', () => {
    const block = parseDelimitedText('A\tB\tC\n1\t2\t0');
    expect(block.rows).toBe(2);
    expect(block.cols).toBe(3);
    expect(block.cells.find((c) => c.r === 1 && c.c === 2)).toMatchObject({ text: '0', value: 0 });
  });

  it('supports CRLF and trailing newline', () => {
    const block = parseDelimitedText('A\tB\r\nC\tD\r\n');
    expect(block.rows).toBe(2);
    expect(block.cells.find((c) => c.r === 1 && c.c === 1)?.text).toBe('D');
  });

  it('falls back to comma when there are no tabs', () => {
    const block = parseDelimitedText('A，B\nC,D');
    expect(block.rows).toBe(2);
    expect(block.cols).toBe(2);
    expect(block.cells.find((c) => c.r === 0 && c.c === 1)?.text).toBe('B');
  });

  it('keeps single-column lines', () => {
    const block = parseDelimitedText('第一行\n第二行\n第三行');
    expect(block.rows).toBe(3);
    expect(block.cols).toBe(1);
  });

  it('handles quoted fields containing tabs and newlines', () => {
    const block = parseDelimitedText('"A\tB"\tC\n"D\nE"\tF');
    expect(block.cells.find((c) => c.r === 0 && c.c === 0)?.text).toBe('A\tB');
    expect(block.cells.find((c) => c.r === 1 && c.c === 0)?.text).toBe('D\nE');
  });

  it('keeps empty trailing fields instead of truncating the row', () => {
    const block = parseDelimitedText('A\t\tC');
    expect(block.cols).toBe(3);
    expect(block.cells.find((c) => c.r === 0 && c.c === 1)?.text).toBe('');
  });

  it('returns an empty block for whitespace-only input', () => {
    expect(parseDelimitedText('   \n\n').rows).toBe(0);
  });
});

describe('blockToDelimitedText', () => {
  it('round-trips a block that has merged cells', () => {
    const block = demoBlockPayload().block;
    const text = blockToDelimitedText(block);
    const reparsed = parseDelimitedText(text);
    expect(reparsed.rows).toBe(block.rows);
    expect(reparsed.cols).toBe(block.cols);
  });

  it('writes numeric 0 so it does not look empty', () => {
    const block = {
      rows: 1,
      cols: 2,
      cells: [
        { r: 0, c: 0, rows: 1, cols: 1, text: '', value: 0 as number | null },
        { r: 0, c: 1, rows: 1, cols: 1, text: 'B', value: null },
      ],
    };
    expect(blockToDelimitedText(block)).toBe('0\tB');
  });
});

describe('simplifyBlock', () => {
  it('flattens merges and keeps every text', () => {
    const block = demoBlockPayload().block;
    const { block: flat, flattened } = simplifyBlock(block);
    expect(flattened).toBe(2);
    expect(flat.cells.every((c) => c.rows === 1 && c.cols === 1)).toBe(true);
    expect(flat.cells.map((c) => c.text)).toEqual(['语文组', '古诗文阅读', '数学组', '函数专题']);
  });
});

describe('comma detection guard', () => {
  it('keeps prose with commas as a single column when counts differ', () => {
    const block = parseDelimitedText('第一行，有逗号\n第二行没有逗号');
    expect(block.cols).toBe(1);
    expect(block.rows).toBe(2);
  });

  it('still splits a consistent comma table', () => {
    const block = parseDelimitedText('A，B，C\nD，E，F');
    expect(block.cols).toBe(3);
  });
});
