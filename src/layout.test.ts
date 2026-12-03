import { describe, expect, it } from 'vitest';
import { countChars, fitSegment, fitProof, isSegmentEmpty, ringArcPath, splitLines, emptyProof } from './layout';

describe('fitSegment 容量判定', () => {
  it('常规边标题在限制内通过', () => {
    const fit = fitSegment('荣誉\n纪念', 'title', 'standard');
    expect(fit.fits).toBe(true);
    expect(fit.charCount).toBe(4);
    expect(fit.lineCount).toBe(2);
  });

  it('字数超限能识别', () => {
    const text = '一二三四五六七八九十一二三四五六'; // 16 字，正好上限
    expect(fitSegment(text, 'title', 'standard').charsOverflow).toBe(false);
    const over = text + '七';
    const fit = fitSegment(over, 'title', 'standard');
    expect(fit.charCount).toBe(17);
    expect(fit.charsOverflow).toBe(true);
    expect(fit.fits).toBe(false);
  });

  it('断行超限与单行过长分别识别', () => {
    const tooManyLines = '一\n二\n三\n四';
    const fitLines = fitSegment(tooManyLines, 'title', 'standard');
    expect(fitLines.linesOverflow).toBe(true);
    expect(fitLines.lineWidthOverflow).toBe(false);

    const longLine = '一二三四五六七八九'; // 9 字，单行上限 8
    const fitWidth = fitSegment(longLine, 'title', 'standard');
    expect(fitWidth.lineWidthOverflow).toBe(true);
    expect(fitWidth.overflowLineIndexes).toEqual([0]);
  });

  it('窄边比常规边更早放不下', () => {
    const text = '职工文体协会成立纪念活动'; // 12 字：常规署名上限 14，窄边 10
    const standard = fitSegment(text, 'signature', 'standard');
    const narrow = fitSegment(text, 'signature', 'narrow');
    expect(standard.fits).toBe(true);
    expect(narrow.fits).toBe(false);
    expect(narrow.charsOverflow).toBe(true);
  });

  it('外圈不允许换行：第二行即超断行', () => {
    const fit = fitSegment('第一行\n第二行', 'ring', 'narrow');
    expect(fit.linesOverflow).toBe(true);
  });

  it('空段判定与计数忽略换行符', () => {
    expect(countChars('\n\n')).toBe(0);
    expect(isSegmentEmpty('  \n ')).toBe(true);
    expect(isSegmentEmpty('字')).toBe(false);
    expect(splitLines('')).toEqual([]);
  });

  it('fitProof 覆盖三段', () => {
    const proof = emptyProof();
    proof.ring.text = '超长'.repeat(20);
    const fit = fitProof(proof, 'narrow');
    expect(fit.ring.fits).toBe(false);
    expect(fit.title.fits).toBe(true);
  });

  it('外圈弧道路径对称且落在顶部', () => {
    const path = ringArcPath(178, 150);
    expect(path).toMatch(/^M /);
    // 形如 M x1 y A r r 0 0 1 x2 y2；起止点 x 关于中心 200 对称
    const nums = path.match(/-?\d+(\.\d+)?/g)!.map(Number);
    const x1 = nums[0];
    const x2 = nums[7];
    expect(Math.abs(x1 + x2 - 400)).toBeLessThan(0.01);
    // 两个端点在同一高度（弧顶居中）
    expect(Math.abs(nums[1] - nums[8])).toBeLessThan(0.01);
  });
});
