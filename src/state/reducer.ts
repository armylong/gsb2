// 主稿文档状态的 reducer：所有会改变编号结果的操作都在这里。
// 编号本身不存储，永远由 engine 从 sections/refs/merges 派生，避免“编号与正文不一致”。

import type { CiteItem, DocState, MergeRecord, Section } from '../types';
import { createInitialState } from '../data/seed';

export type DocAction =
  | { type: 'RESET' }
  | { type: 'MOVE_SECTION'; sectionId: string; direction: -1 | 1 }
  | { type: 'TOGGLE_HIDDEN'; sectionId: string }
  | { type: 'MOVE_CITATION'; itemId: string; targetSectionId: string; targetParagraphId: string }
  | { type: 'CONFIRM_MERGE'; survivorId: string; mergedId: string; affectedItemIds: string[] }
  | { type: 'UNDO_MERGE'; mergeId: string }
  | { type: 'RESTORE_DELETED'; refId: string };

export function initialDocState(): DocState {
  return createInitialState();
}

function cloneSections(sections: Section[]): Section[] {
  return sections.map((s) => ({
    ...s,
    paragraphs: s.paragraphs.map((p) => ({ ...p, segments: [...p.segments] })),
  }));
}

function moveSection(doc: DocState, sectionId: string, direction: -1 | 1): DocState {
  const index = doc.sections.findIndex((s) => s.id === sectionId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= doc.sections.length) return doc;
  const sections = [...doc.sections];
  const [moved] = sections.splice(index, 1);
  sections.splice(target, 0, moved);
  return { ...doc, sections };
}

function toggleHidden(doc: DocState, sectionId: string): DocState {
  return {
    ...doc,
    sections: doc.sections.map((s) => (s.id === sectionId ? { ...s, hidden: !s.hidden } : s)),
  };
}

/**
 * 把一条引用实例移动到目标段落末尾（成为该段一个新的引用组）。
 * 引用实例 id 与 refId 保持不变——这是合并撤回后“来源回到合并前”的基础。
 */
function moveCitation(
  doc: DocState,
  itemId: string,
  targetSectionId: string,
  targetParagraphId: string,
): DocState {
  const sections = cloneSections(doc.sections);
  let movedItem: CiteItem | null = null;

  for (const section of sections) {
    for (const paragraph of section.paragraphs) {
      const nextSegments = [];
      for (const seg of paragraph.segments) {
        if (seg.kind !== 'cite') {
          nextSegments.push(seg);
          continue;
        }
        const idx = seg.items.findIndex((i) => i.id === itemId);
        if (idx === -1) {
          nextSegments.push(seg);
          continue;
        }
        movedItem = seg.items[idx];
        const remaining = seg.items.filter((i) => i.id !== itemId);
        if (remaining.length > 0) {
          nextSegments.push({ ...seg, items: remaining });
        }
        // 组被移空时整组移除。
      }
      paragraph.segments = nextSegments;
    }
  }

  if (!movedItem) return doc;
  const targetSection = sections.find((s) => s.id === targetSectionId);
  const targetParagraph = targetSection?.paragraphs.find((p) => p.id === targetParagraphId);
  if (!targetParagraph) return doc;

  targetParagraph.segments.push({
    kind: 'cite',
    id: `g-move-${itemId}`,
    items: [movedItem],
  });

  return { ...doc, sections };
}

function confirmMerge(
  doc: DocState,
  survivorId: string,
  mergedId: string,
  affectedItemIds: string[],
): DocState {
  if (survivorId === mergedId) return doc;
  const survivor = doc.refs.find((r) => r.id === survivorId);
  const mergedIndex = doc.refs.findIndex((r) => r.id === mergedId);
  const merged = doc.refs[mergedIndex];
  if (!survivor || !merged || mergedIndex < 0) return doc;

  const record: MergeRecord = {
    id: `merge-${doc.seq + 1}-${Date.now().toString(36)}`,
    at: Date.now(),
    survivorId,
    mergedId,
    survivorSnapshot: { ...survivor },
    mergedSnapshot: { ...merged },
    affectedItemIds: [...affectedItemIds],
    mergedIndex,
  };

  return {
    ...doc,
    seq: doc.seq + 1,
    refs: doc.refs.filter((r) => r.id !== mergedId),
    merges: [...doc.merges, record],
  };
}

function undoMerge(doc: DocState, mergeId: string): DocState {
  const record = doc.merges.find((m) => m.id === mergeId);
  if (!record) return doc;
  const refs = [...doc.refs];
  if (!refs.some((r) => r.id === record.mergedId)) {
    const insertAt = Math.max(0, Math.min(record.mergedIndex, refs.length));
    refs.splice(insertAt, 0, { ...record.mergedSnapshot });
  }
  return { ...doc, refs, merges: doc.merges.filter((m) => m.id !== mergeId) };
}

function restoreDeleted(doc: DocState, refId: string): DocState {
  const entry = doc.deletedRefs.find((r) => r.id === refId);
  if (!entry) return doc;
  return {
    ...doc,
    refs: [...doc.refs, { ...entry }],
    deletedRefs: doc.deletedRefs.filter((r) => r.id !== refId),
  };
}

export function docReducer(doc: DocState, action: DocAction): DocState {
  switch (action.type) {
    case 'RESET':
      return initialDocState();
    case 'MOVE_SECTION':
      return moveSection(doc, action.sectionId, action.direction);
    case 'TOGGLE_HIDDEN':
      return toggleHidden(doc, action.sectionId);
    case 'MOVE_CITATION':
      return moveCitation(doc, action.itemId, action.targetSectionId, action.targetParagraphId);
    case 'CONFIRM_MERGE':
      return confirmMerge(doc, action.survivorId, action.mergedId, action.affectedItemIds);
    case 'UNDO_MERGE':
      return undoMerge(doc, action.mergeId);
    case 'RESTORE_DELETED':
      return restoreDeleted(doc, action.refId);
    default:
      return doc;
  }
}

/** 定位某条引用实例当前所在的章节/段落/组（移动弹窗等用）。 */
export function findItemLocation(
  doc: DocState,
  itemId: string,
): { section: Section; paragraphId: string; groupId: string } | null {
  for (const section of doc.sections) {
    for (const paragraph of section.paragraphs) {
      for (const seg of paragraph.segments) {
        if (seg.kind === 'cite' && seg.items.some((i) => i.id === itemId)) {
          return { section, paragraphId: paragraph.id, groupId: seg.id };
        }
      }
    }
  }
  return null;
}

/** 定位某个引用组（移动弹窗以组为单位打开）。 */
export function findGroupLocation(
  doc: DocState,
  groupId: string,
): { section: Section; paragraphId: string; group: Extract<Section['paragraphs'][number]['segments'][number], { kind: 'cite' }> } | null {
  for (const section of doc.sections) {
    for (const paragraph of section.paragraphs) {
      for (const seg of paragraph.segments) {
        if (seg.kind === 'cite' && seg.id === groupId) {
          return { section, paragraphId: paragraph.id, group: seg };
        }
      }
    }
  }
  return null;
}
