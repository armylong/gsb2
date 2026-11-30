import type { LabelDoc, LangCode, LangDoc, Paragraph } from '../types';
import { LANG_ORDER } from '../types';
import { collectFnRefs } from './markup';

export type IssueKind =
  | 'missing-paragraph'
  | 'orphan-paragraph'
  | 'order-mismatch'
  | 'empty-paragraph'
  | 'footnote-ref-missing'
  | 'footnote-unused';

export interface DocIssue {
  kind: IssueKind;
  lang: LangCode | null;
  paragraphId: string | null;
  message: string;
}

const other = (lang: LangCode): LangCode => (lang === 'zh' ? 'ar' : 'zh');

function checkFootnotes(doc: LangDoc, issues: DocIssue[]): void {
  const defined = new Map<string, string>();
  for (const p of doc.paragraphs) {
    for (const fn of p.footnotes) {
      defined.set(fn.id, p.id);
    }
  }
  const used = new Set<string>();
  for (const p of doc.paragraphs) {
    for (const refId of collectFnRefs(p.text)) {
      used.add(refId);
      if (!defined.has(refId)) {
        issues.push({
          kind: 'footnote-ref-missing',
          lang: doc.lang,
          paragraphId: p.id,
          message: `${doc.lang} 段落 ${p.id} 引用了不存在的脚注 ${refId}`,
        });
      }
    }
  }
  for (const [fnId, pId] of defined) {
    if (!used.has(fnId)) {
      issues.push({
        kind: 'footnote-unused',
        lang: doc.lang,
        paragraphId: pId,
        message: `${doc.lang} 段落 ${pId} 的脚注 ${fnId} 未被正文引用`,
      });
    }
  }
}

/**
 * 核对两种语言：
 * - 缺段（一边有、另一边没有，或文本为空）
 * - 顺序错位（共有段落的排列顺序不一致）
 * - 脚注引用完整性
 */
export function validateDoc(doc: LabelDoc): DocIssue[] {
  const issues: DocIssue[] = [];
  const [a, b] = LANG_ORDER.map((l) => doc.docs[l]);

  for (const lang of LANG_ORDER) {
    const cur = doc.docs[lang];
    const peer = doc.docs[other(lang)];
    const peerIds = new Set(peer.paragraphs.map((p) => p.id));
    for (const p of cur.paragraphs) {
      if (p.text.trim() === '') {
        issues.push({
          kind: 'empty-paragraph',
          lang,
          paragraphId: p.id,
          message: `${lang} 段落 ${p.id} 内容为空（按缺段处理）`,
        });
      }
      if (!peerIds.has(p.id)) {
        issues.push({
          kind: 'orphan-paragraph',
          lang,
          paragraphId: p.id,
          message: `${lang} 段落 ${p.id} 在 ${peer.lang} 中没有对应段落`,
        });
      }
    }
    for (const p of peer.paragraphs) {
      if (!cur.paragraphs.some((q) => q.id === p.id)) {
        issues.push({
          kind: 'missing-paragraph',
          lang,
          paragraphId: p.id,
          message: `${lang} 缺少与 ${peer.lang} 段落 ${p.id} 对应的内容`,
        });
      }
    }
  }

  // 顺序错位：取两边共有 id，比较各自的相对顺序
  const common = a.paragraphs.filter((pa) => b.paragraphs.some((pb) => pb.id === pa.id));
  const orderInB = new Map(b.paragraphs.map((p, i) => [p.id, i]));
  for (let i = 1; i < common.length; i++) {
    const prev = orderInB.get(common[i - 1].id)!;
    const cur = orderInB.get(common[i].id)!;
    if (cur < prev) {
      issues.push({
        kind: 'order-mismatch',
        lang: null,
        paragraphId: common[i].id,
        message: `段落 ${common[i].id} 在两种语言中的相对顺序不一致`,
      });
      break; // 一处错位即报告，避免重复刷屏
    }
  }

  checkFootnotes(a, issues);
  checkFootnotes(b, issues);
  return issues;
}

/** 以指定语言的段落顺序为基准，把另一语言的共有段落重排为相同顺序（缺段补空段） */
export function alignDoc(doc: LabelDoc, anchor: LangCode = 'zh'): LabelDoc {
  const next: LabelDoc = structuredClone(doc);
  const anchorDoc = next.docs[anchor];
  for (const lang of LANG_ORDER) {
    if (lang === anchor) continue;
    const target = next.docs[lang];
    const byId = new Map(target.paragraphs.map((p) => [p.id, p]));
    const aligned: Paragraph[] = anchorDoc.paragraphs.map((p) => {
      const existing = byId.get(p.id);
      return existing ?? { id: p.id, text: '', footnotes: [] };
    });
    // 锚点里没有、但目标语言独有的段落追加到末尾
    const anchorIds = new Set(anchorDoc.paragraphs.map((p) => p.id));
    for (const p of target.paragraphs) {
      if (!anchorIds.has(p.id)) aligned.push(p);
    }
    target.paragraphs = aligned;
  }
  return next;
}
