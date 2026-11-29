import type { Chapter, Doc, LinkOcc, LinkStatus, LinkTarget, Para } from './types';

const LINK_RE = /\[\[([^\[\]]+)\]\]/g;

export function parseTarget(inner: string): { target: LinkTarget; display: string } | null {
  const pipe = inner.indexOf('|');
  const head = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
  const display = (pipe >= 0 ? inner.slice(pipe + 1) : head).trim();
  if (!head) return null;
  if (head.includes('/')) {
    const slash = head.indexOf('/');
    const docId = head.slice(0, slash).trim();
    const rest = head.slice(slash + 1).trim();
    const hash = rest.indexOf('#');
    const chapter = (hash >= 0 ? rest.slice(0, hash) : rest).trim();
    const para = hash >= 0 ? rest.slice(hash + 1).trim() : undefined;
    if (!docId || !chapter) return null;
    return { target: { kind: 'ref', docId, chapter, para: para || undefined }, display };
  }
  return { target: { kind: 'title', title: head }, display };
}

export function buildRaw(target: LinkTarget, display?: string): string {
  const head =
    target.kind === 'ref'
      ? `${target.docId}/${target.chapter}${target.para ? `#${target.para}` : ''}`
      : target.title;
  // 显示文本与目标首段相同则不重复写
  return display && display !== head ? `[[${head}|${display}]]` : `[[${head}]]`;
}

export function parseLinksInText(text: string): { raw: string; target: LinkTarget; display: string }[] {
  const out: { raw: string; target: LinkTarget; display: string }[] = [];
  for (const m of text.matchAll(LINK_RE)) {
    const p = parseTarget(m[1]);
    if (p) out.push({ raw: m[0], ...p });
  }
  return out;
}

export function findChapter(doc: Doc, num: string): Chapter | undefined {
  return doc.chapters.find((c) => c.num === num);
}

export function locatePara(doc: Doc, paraId: string): { chapter: Chapter; para: Para } | undefined {
  for (const chapter of doc.chapters) {
    const para = chapter.paras.find((p) => p.id === paraId);
    if (para) return { chapter, para };
  }
  return undefined;
}

function resolve(docs: Doc[], target: LinkTarget): LinkStatus {
  if (target.kind === 'title') {
    const matches: { docId: string; chapterId: string }[] = [];
    for (const d of docs)
      for (const c of d.chapters)
        if (c.title === target.title) matches.push({ docId: d.id, chapterId: c.id });
    if (matches.length === 0) return { kind: 'title-missing', title: target.title };
    if (matches.length > 1) return { kind: 'ambiguous', title: target.title, matches };
    return { kind: 'ok', docId: matches[0].docId, chapterId: matches[0].chapterId };
  }
  const doc = docs.find((d) => d.id === target.docId);
  if (!doc) return { kind: 'doc-missing', docId: target.docId }; // 文档未载入,保留原文,补载后可重查
  const chapter = findChapter(doc, target.chapter);
  if (!chapter) return { kind: 'chapter-missing', docId: target.docId, chapter: target.chapter };
  if (target.para) {
    const para = chapter.paras.find((p) => p.id === target.para);
    if (!para)
      return { kind: 'para-missing', docId: target.docId, chapter: target.chapter, para: target.para };
    return { kind: 'ok', docId: doc.id, chapterId: chapter.id, paraId: para.id };
  }
  return { kind: 'ok', docId: doc.id, chapterId: chapter.id };
}

/** 收集全部文档中的所有链接及其解析状态(派生数据,文档变化后自动重查) */
export function collectLinks(docs: Doc[]): LinkOcc[] {
  const out: LinkOcc[] = [];
  for (const doc of docs) {
    for (const chapter of doc.chapters) {
      for (const para of chapter.paras) {
        parseLinksInText(para.text).forEach((l, index) => {
          out.push({
            docId: doc.id,
            paraId: para.id,
            index,
            raw: l.raw,
            target: l.target,
            display: l.display,
            status: resolve(docs, l.target),
          });
        });
      }
    }
  }
  return out;
}

export function isBroken(s: LinkStatus): boolean {
  return s.kind !== 'ok';
}

export function statusLabel(s: LinkStatus): string {
  switch (s.kind) {
    case 'ok':
      return '有效';
    case 'doc-missing':
      return `目标文档「${s.docId}」未载入`;
    case 'chapter-missing':
      return `章号 ${s.chapter} 在「${s.docId}」中不存在`;
    case 'para-missing':
      return `段落 ${s.para} 不存在`;
    case 'title-missing':
      return `没有标题为「${s.title}」的章节`;
    case 'ambiguous':
      return `标题「${s.title}」有 ${s.matches.length} 处重名`;
  }
}

/** 入链:解析结果落在指定段落(精确)或其所在章节(章级)的链接 */
export function incomingTo(
  links: LinkOcc[],
  docs: Doc[],
  docId: string,
  paraId: string,
): LinkOcc[] {
  const doc = docs.find((d) => d.id === docId);
  if (!doc) return [];
  const loc = locatePara(doc, paraId);
  if (!loc) return [];
  return links.filter((l) => {
    if (l.status.kind !== 'ok') return false;
    if (l.docId === docId && l.paraId === paraId) return false; // 不算自己
    if (l.status.paraId) return l.status.docId === docId && l.status.paraId === paraId;
    return l.status.docId === docId && l.status.chapterId === loc.chapter.id;
  });
}

/** 按标题引用某标题的所有链接(改标题时的受影响项) */
export function findTitleRefs(docs: Doc[], title: string): LinkOcc[] {
  return collectLinks(docs).filter(
    (l) => l.target.kind === 'title' && l.target.title === title,
  );
}

/** 精确指向 docId/chapterNum#paraId 的链接(移动段落时的受影响入链) */
export function findRefsToPara(
  docs: Doc[],
  docId: string,
  chapterNum: string,
  paraId: string,
): LinkOcc[] {
  return collectLinks(docs).filter(
    (l) =>
      l.target.kind === 'ref' &&
      l.target.docId === docId &&
      l.target.chapter === chapterNum &&
      l.target.para === paraId,
  );
}

/** 把段落文本中第 index 个链接替换为 newRaw,其余原样保留 */
export function replaceLinkInText(text: string, index: number, newRaw: string): string {
  let i = -1;
  return text.replace(LINK_RE, (m) => {
    i += 1;
    return i === index ? newRaw : m;
  });
}

export function applyLinkReplacement(
  docs: Doc[],
  docId: string,
  paraId: string,
  linkIndex: number,
  newRaw: string,
): Doc[] {
  return docs.map((d) =>
    d.id !== docId
      ? d
      : {
          ...d,
          chapters: d.chapters.map((c) => ({
            ...c,
            paras: c.paras.map((p) =>
              p.id !== paraId ? p : { ...p, text: replaceLinkInText(p.text, linkIndex, newRaw) },
            ),
          })),
        },
  );
}

/** 章节定位标签:重名标题靠「文档 + 章号」区分 */
export function chapterLabel(docs: Doc[], docId: string, chapterId: string): string {
  const doc = docs.find((d) => d.id === docId);
  const ch = doc?.chapters.find((c) => c.id === chapterId);
  if (!doc || !ch) return `${docId} / ?`;
  return `《${doc.title}》${ch.num} ${ch.title}`;
}

export function paraLocLabel(docs: Doc[], docId: string, paraId: string): string {
  const doc = docs.find((d) => d.id === docId);
  if (!doc) return docId;
  const loc = locatePara(doc, paraId);
  if (!loc) return doc.title;
  return `《${doc.title}》${loc.chapter.num} ${loc.chapter.title}`;
}
