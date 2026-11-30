import { describe, expect, it } from 'vitest';
import { buildSampleDoc } from '../sampleData';
import {
  addFootnote,
  addParagraphGroup,
  ensureParagraph,
  moveParagraphGroup,
  numberingFor,
  removeParagraphGroup,
  updateParagraphText,
} from './docOps';

describe('段落组成组操作', () => {
  it('新增组在两种语言里用相同 id 配对', () => {
    const { doc, id } = addParagraphGroup(buildSampleDoc());
    expect(doc.docs.zh.paragraphs.some((p) => p.id === id)).toBe(true);
    expect(doc.docs.ar.paragraphs.some((p) => p.id === id)).toBe(true);
  });

  it('删除组同时删掉两种语言的对应段落', () => {
    const src = buildSampleDoc();
    const next = removeParagraphGroup(src, 'grp-2');
    expect(next.docs.zh.paragraphs.some((p) => p.id === 'grp-2')).toBe(false);
    expect(next.docs.ar.paragraphs.some((p) => p.id === 'grp-2')).toBe(false);
  });

  it('成组移动不拆散配对：两边一起换序', () => {
    const src = buildSampleDoc();
    const next = moveParagraphGroup(src, 'grp-1', 1);
    expect(next.docs.zh.paragraphs.map((p) => p.id)[0]).toBe('grp-2');
    expect(next.docs.ar.paragraphs.map((p) => p.id)[0]).toBe('grp-4');
  });

  it('缺段语言跳过移动，不破坏它自己的顺序', () => {
    const src = buildSampleDoc();
    // ar 没有 grp-3；移动 grp-3 不应给 ar 制造空洞
    const next = moveParagraphGroup(src, 'grp-3', -1);
    expect(next.docs.ar.paragraphs.map((p: { id: string }) => p.id)).toEqual(
      src.docs.ar.paragraphs.map((p) => p.id),
    );
    expect(next.docs.zh.paragraphs.map((p) => p.id)).toEqual([
      'grp-1',
      'grp-3',
      'grp-2',
      'grp-4',
    ]);
  });

  it('ensureParagraph 在缺失语言补同 id 空段并对齐位置', () => {
    const next = ensureParagraph(buildSampleDoc(), 'ar', 'grp-3');
    const ar = next.docs.ar.paragraphs;
    expect(ar.some((p) => p.id === 'grp-3')).toBe(true);
    // 与中文位置一致（中文 grp-3 在下标 2）
    expect(ar[2].id).toBe('grp-3');
  });
});

describe('脚注随段落移动并重新编号', () => {
  it('添加脚注：定义挂在段落上并在正文插入引用', () => {
    const src = buildSampleDoc();
    const { doc, footnoteId } = addFootnote(src, 'zh', 'grp-3');
    const p = doc.docs.zh.paragraphs.find((q) => q.id === 'grp-3')!;
    expect(p.footnotes.some((f) => f.id === footnoteId)).toBe(true);
    expect(p.text.endsWith(`[[fn:${footnoteId}]]`)).toBe(true);
  });

  it('移动段落后脚注号按新顺序从 1 重排，定义与引用的对应关系不变', () => {
    const src = buildSampleDoc();
    const before = numberingFor(src, 'zh');
    expect(before.byId['fn-a1']).toBe(1);
    expect(before.byId['fn-a2']).toBe(2);
    expect(before.byId['fn-a4']).toBe(3);

    // grp-1（含 fn-a1）下移一位
    const moved = moveParagraphGroup(src, 'grp-1', 1);
    const after = numberingFor(moved, 'zh');
    expect(after.byId['fn-a2']).toBe(1);
    expect(after.byId['fn-a1']).toBe(2);
    expect(after.byId['fn-a4']).toBe(3);

    // 定义仍挂在原段落上（对应关系保持）
    const p1 = moved.docs.zh.paragraphs.find((q) => q.id === 'grp-1')!;
    expect(p1.footnotes.map((f) => f.id)).toEqual(['fn-a1']);
  });

  it('编辑正文不改变脚注定义与引用的绑定', () => {
    const next = updateParagraphText(
      buildSampleDoc(),
      'zh',
      'grp-1',
      '改写后的正文[[fn:fn-a1]]',
    );
    const p = next.docs.zh.paragraphs.find((q) => q.id === 'grp-1')!;
    expect(p.footnotes[0].id).toBe('fn-a1');
    expect(numberingFor(next, 'zh').byId['fn-a1']).toBe(1);
  });
});
