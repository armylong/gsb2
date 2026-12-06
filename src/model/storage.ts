import type { Lacing } from './lacing';

// 纯前端本地保存: 自动草稿 + 命名存档, 全部放在 localStorage。
const DRAFT_KEY = 'lacing-tutor:draft';
const INDEX_KEY = 'lacing-tutor:saved-index';
const savedKey = (name: string) => `lacing-tutor:saved:${name}`;

export interface SavedDoc {
  name: string;
  lacing: Lacing;
  source: string;
  savedAt: number;
}

function safeParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function saveDraft(lacing: Lacing): void {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(lacing));
  } catch {
    /* 隐私模式等场景静默失败 */
  }
}

export function loadDraft(): Lacing | null {
  return safeParse<Lacing>(localStorage.getItem(DRAFT_KEY));
}

export function listSaved(): Array<{ name: string; savedAt: number }> {
  const index = safeParse<Array<{ name: string; savedAt: number }>>(
    localStorage.getItem(INDEX_KEY),
  );
  return index ?? [];
}

export function saveDoc(name: string, lacing: Lacing, source: string): SavedDoc {
  const doc: SavedDoc = { name, lacing, source, savedAt: Date.now() };
  localStorage.setItem(savedKey(name), JSON.stringify(doc));
  const index = listSaved().filter((x) => x.name !== name);
  index.push({ name, savedAt: doc.savedAt });
  localStorage.setItem(INDEX_KEY, JSON.stringify(index));
  return doc;
}

export function loadDoc(name: string): SavedDoc | null {
  return safeParse<SavedDoc>(localStorage.getItem(savedKey(name)));
}

export function deleteDoc(name: string): void {
  localStorage.removeItem(savedKey(name));
  const index = listSaved().filter((x) => x.name !== name);
  localStorage.setItem(INDEX_KEY, JSON.stringify(index));
}
