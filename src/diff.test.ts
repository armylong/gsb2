import { describe, expect, it } from 'vitest';
import { diffChars, diffProofs } from './diff';
import { emptyProof } from './layout';

describe('diffChars 逐字 LCS', () => {
  it('相同字符串全部 equal', () => {
    const parts = diffChars('纪念章', '纪念章');
    expect(parts).toHaveLength(1);
    expect(parts[0].op).toBe('equal');
  });

  it('标出新增与删除', () => {
    const parts = diffChars('甲乙丙', '甲丁丙');
    const ops = parts.map((p) => p.op).join(',');
    expect(ops).toContain('removed');
    expect(ops).toContain('added');
    const removed = parts.filter((p) => p.op === 'removed').map((p) => p.text).join('');
    const added = parts.filter((p) => p.op === 'added').map((p) => p.text).join('');
    expect(removed).toBe('乙');
    expect(added).toBe('丁');
  });

  it('换行符也参与 diff，可发现断行变化', () => {
    const parts = diffChars('荣誉纪念', '荣誉\n纪念');
    expect(parts.some((p) => p.op === 'added' && p.text.includes('\n'))).toBe(true);
  });
});

describe('diffProofs 段级比较', () => {
  it('识别文字、断行、对齐三类变化', () => {
    const oldP = emptyProof();
    oldP.title = { text: '荣誉纪念', align: 'center' };
    const newP = emptyProof();
    newP.title = { text: '荣誉\n纪念章', align: 'left' };

    const diff = diffProofs(oldP, newP);
    const t = diff.segments.title;
    expect(t.textChanged).toBe(true);
    expect(t.alignChanged).toBe(true);
    expect(t.lineCountChanged).toBe(true);
    expect(t.oldLineCount).toBe(1);
    expect(t.newLineCount).toBe(2);
    expect(diff.changedKeys).toContain('title');
  });

  it('旧版缺段时显式标出 missingInOld', () => {
    const oldP = emptyProof(); // 署名空
    const newP = emptyProof();
    newP.signature = { text: '职工文体协会', align: 'center' };
    const diff = diffProofs(oldP, newP);
    expect(diff.segments.signature.missingInOld).toBe(true);
    expect(diff.segments.signature.textChanged).toBe(true);
  });

  it('完全一致时 hasChanges 为 false', () => {
    const p = emptyProof();
    p.title.text = '同一份';
    expect(diffProofs(p, p).hasChanges).toBe(false);
  });
});
