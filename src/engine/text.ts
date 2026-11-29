/** 按码点而不是 UTF-16 单元处理文本，组合字符（á = U+00E1）也只算一个字 */
import type { LabDoc } from './types.js';

export function codePointLength(text: string): number {
  return Array.from(text).length;
}

export function sliceByCodePoints(text: string, start: number, end?: number): string {
  return Array.from(text).slice(start, end).join('');
}

export function docSelection(doc: { text: string; anchor: number; focus: number }) {
  const start = Math.min(doc.anchor, doc.focus);
  const end = Math.max(doc.anchor, doc.focus);
  return { start, end, collapsed: start === end };
}

/** 在选区（或折叠光标）处写入文本，返回新文档，光标落在插入内容之后 */
export function insertAtSelection(
  doc: LabDoc,
  insert: string,
): LabDoc {
  const { start, end } = docSelection(doc);
  const chars = Array.from(doc.text);
  const next = chars.slice(0, start).concat(Array.from(insert), chars.slice(end)).join('');
  const pos = start + codePointLength(insert);
  return { text: next, anchor: pos, focus: pos };
}

/** 退格：有选区删选区，否则删光标前一个码点 */
export function deleteBackward(doc: LabDoc): LabDoc {
  const { start, end } = docSelection(doc);
  const chars = Array.from(doc.text);
  if (!docSelection(doc).collapsed) {
    const next = chars.slice(0, start).concat(chars.slice(end)).join('');
    return { text: next, anchor: start, focus: start };
  }
  if (start === 0) return doc;
  const next = chars.slice(0, start - 1).concat(chars.slice(start)).join('');
  return { text: next, anchor: start - 1, focus: start - 1 };
}
