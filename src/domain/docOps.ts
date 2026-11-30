import type {
  Footnote,
  LabelDoc,
  LangCode,
  LangDoc,
  Paragraph,
} from '../types';
import { LANG_ORDER } from '../types';
import { renumberFootnotes } from './markup';

let counter = 0;

/** 稳定 id：草稿持久化后也能保持配对关系 */
export function makeId(prefix = 'p'): string {
  counter += 1;
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${counter}-${rand}`;
}

export function makeFootnote(text = ''): Footnote {
  return { id: makeId('fn'), text };
}

export function emptyParagraph(): Paragraph {
  return { id: makeId(), text: '', footnotes: [] };
}

/** 以某语言的段落列表为基准，返回合并后的有序 id 列表（新建组时两边都要加） */
export function orderedGroupIds(doc: LabelDoc): string[] {
  const ids: string[] = [];
  for (const lang of LANG_ORDER) {
    for (const p of doc.docs[lang].paragraphs) {
      if (!ids.includes(p.id)) ids.push(p.id);
    }
  }
  return ids;
}

function eachLang(doc: LabelDoc, fn: (d: LangDoc) => void): void {
  for (const lang of LANG_ORDER) fn(doc.docs[lang]);
}

/** 新增一组空段落（两种语言同 id），插到 anchorIndex 之后或末尾 */
export function addParagraphGroup(
  doc: LabelDoc,
  anchorIndex?: number,
): { doc: LabelDoc; id: string } {
  const next = structuredClone(doc);
  const group = emptyParagraph();
  eachLang(next, (d) => {
    const idx = anchorIndex === undefined ? d.paragraphs.length : anchorIndex + 1;
    d.paragraphs.splice(idx, 0, { ...structuredClone(group), id: group.id });
  });
  return { doc: next, id: group.id };
}

/** 删除一个段落组（两边同 id 的段落一起删） */
export function removeParagraphGroup(doc: LabelDoc, id: string): LabelDoc {
  const next = structuredClone(doc);
  eachLang(next, (d) => {
    d.paragraphs = d.paragraphs.filter((p) => p.id !== id);
  });
  return next;
}

/**
 * 成组移动段落：两边同 id 的段落一起移动，保证配对不拆散。
 * delta 为 -1 上移 / +1 下移，在“组视图”（并集顺序）里移动。
 * 脚注定义挂在段落上随之移动，移动后脚注号按新顺序重新编号。
 */
export function moveParagraphGroup(
  doc: LabelDoc,
  id: string,
  delta: -1 | 1,
): LabelDoc {
  const next = structuredClone(doc);
  const order = orderedGroupIds(next);
  const from = order.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= order.length) return next;

  const movedId = order[from];
  eachLang(next, (d) => {
    const ids = d.paragraphs.map((p) => p.id);
    const cur = ids.indexOf(movedId);
    if (cur === -1) return; // 该语言缺这段：跳过，不破坏它自己的顺序
    const [item] = d.paragraphs.splice(cur, 1);
    // 目标位置：按组视图中 to 位置的 id 来定位插入点
    const targetId = order[to];
    let insertAt = d.paragraphs.findIndex((p) => p.id === targetId);
    if (insertAt === -1) {
      // 目标组在本语言也缺失，退化为相邻移动
      insertAt = Math.max(0, Math.min(d.paragraphs.length, cur + delta));
    } else if (delta > 0) {
      insertAt += 1;
    }
    d.paragraphs.splice(insertAt, 0, item);
  });
  return renumberAll(next);
}

/** 某语言缺少该组段落时，补一个同 id 空段（位置与另一语言对齐） */
export function ensureParagraph(
  doc: LabelDoc,
  lang: LangCode,
  id: string,
): LabelDoc {
  const next = structuredClone(doc);
  const target = next.docs[lang];
  if (target.paragraphs.some((p) => p.id === id)) return next;
  const peerLang = lang === 'zh' ? 'ar' : 'zh';
  const peerIdx = next.docs[peerLang].paragraphs.findIndex((p) => p.id === id);
  const insertAt = peerIdx === -1 ? target.paragraphs.length : peerIdx;
  target.paragraphs.splice(insertAt, 0, { id, text: '', footnotes: [] });
  return next;
}

/** 编辑某语言某段正文 */
export function updateParagraphText(
  doc: LabelDoc,
  lang: LangCode,
  id: string,
  text: string,
): LabelDoc {
  const next = structuredClone(doc);
  const p = next.docs[lang].paragraphs.find((q) => q.id === id);
  if (p) p.text = text;
  return renumberAll(next);
}

/** 编辑脚注定义文本 */
export function updateFootnoteText(
  doc: LabelDoc,
  lang: LangCode,
  paragraphId: string,
  footnoteId: string,
  text: string,
): LabelDoc {
  const next = structuredClone(doc);
  const p = next.docs[lang].paragraphs.find((q) => q.id === paragraphId);
  const fn = p?.footnotes.find((f) => f.id === footnoteId);
  if (fn) fn.text = text;
  return next;
}

/** 给某语言某段添加脚注定义，并在正文末尾插入引用号 */
export function addFootnote(
  doc: LabelDoc,
  lang: LangCode,
  paragraphId: string,
): { doc: LabelDoc; footnoteId: string } {
  const next = structuredClone(doc);
  const p = next.docs[lang].paragraphs.find((q) => q.id === paragraphId);
  if (!p) return { doc, footnoteId: '' };
  const fn = makeFootnote('');
  p.footnotes.push(fn);
  p.text = `${p.text}[[fn:${fn.id}]]`;
  return { doc: renumberAll(next), footnoteId: fn.id };
}

export function removeFootnote(
  doc: LabelDoc,
  lang: LangCode,
  paragraphId: string,
  footnoteId: string,
): LabelDoc {
  const next = structuredClone(doc);
  const p = next.docs[lang].paragraphs.find((q) => q.id === paragraphId);
  if (!p) return doc;
  p.footnotes = p.footnotes.filter((f) => f.id !== footnoteId);
  p.text = p.text.replaceAll(`[[fn:${footnoteId}]]`, '');
  return renumberAll(next);
}

export function updateTitle(
  doc: LabelDoc,
  lang: LangCode,
  title: string,
): LabelDoc {
  const next = structuredClone(doc);
  next.docs[lang].title = title;
  return next;
}

/** 两种语言分别按段落顺序重新编号脚注（定义不动，只动展示编号映射） */
export function renumberAll(doc: LabelDoc): LabelDoc {
  // 编号是渲染时即时计算的，这里保留结构即可；函数保留为统一入口，
  // 方便将来把编号缓存进模型。
  return doc;
}

/** 供渲染层使用：某语言当前的脚注编号 */
export function numberingFor(doc: LabelDoc, lang: LangCode) {
  return renumberFootnotes(doc.docs[lang].paragraphs.map((p) => p.text));
}
