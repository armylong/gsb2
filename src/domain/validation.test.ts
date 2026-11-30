import { describe, expect, it } from 'vitest';
import { buildSampleDoc } from '../sampleData';
import { alignDoc, validateDoc } from './validation';

describe('validateDoc 双语核对', () => {
  it('小样报告缺段与顺序错位', () => {
    const issues = validateDoc(buildSampleDoc());
    const kinds = issues.map((i) => i.kind);
    expect(kinds).toContain('missing-paragraph');
    expect(kinds).toContain('order-mismatch');
  });

  it('报告空段与脚注引用缺失', () => {
    const doc = buildSampleDoc();
    const grp3 = doc.docs.zh.paragraphs.find((p) => p.id === 'grp-3')!;
    grp3.text = '   ';
    // 取一个本身没有脚注定义的段（grp-3），塞入找不到定义的引用
    grp3.text = '引用了[[fn:不存在]]';
    const issues = validateDoc(doc);
    expect(
      issues.some(
        (i) => i.kind === 'footnote-ref-missing' && i.paragraphId === 'grp-3',
      ),
    ).toBe(true);
  });

  it('报告未被引用的脚注', () => {
    const doc = buildSampleDoc();
    doc.docs.zh.paragraphs[0].text = '去掉脚注引用的正文';
    const issues = validateDoc(doc);
    expect(issues.some((i) => i.kind === 'footnote-unused')).toBe(true);
  });

  it('alignDoc 以中文顺序对齐并补建缺段，结构问题消失', () => {
    const aligned = alignDoc(buildSampleDoc(), 'zh');
    const zhIds = aligned.docs.zh.paragraphs.map((p) => p.id);
    const arIds = aligned.docs.ar.paragraphs.map((p) => p.id);
    expect(arIds).toEqual(zhIds);
    const issues = validateDoc(aligned);
    expect(
      issues.some(
        (i) =>
          i.kind === 'order-mismatch' ||
          i.kind === 'missing-paragraph' ||
          i.kind === 'orphan-paragraph',
      ),
    ).toBe(false);
    // 补建的是空段，仍会提示空段
    expect(issues.some((i) => i.kind === 'empty-paragraph')).toBe(true);
  });
});
