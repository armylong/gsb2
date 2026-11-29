import type { DraftState, SavedBundle } from './types';

export const STORAGE_KEY = 'material-picker/saved-bundle/v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function sanitizeDraft(value: unknown): DraftState {
  const source = (value ?? {}) as Partial<DraftState>;
  return {
    rules: { ...(source.rules ?? {}) },
    picks: { ...(source.picks ?? {}) },
    exclusions: { ...(source.exclusions ?? {}) },
    sectionExclusions: { ...(source.sectionExclusions ?? {}) },
    nextOrder:
      typeof source.nextOrder === 'number' && source.nextOrder > 0
        ? source.nextOrder
        : computeNextOrder(source),
  };
}

function computeNextOrder(source: Partial<DraftState>): number {
  let max = 0;
  const consider = (mark?: { order?: number }) => {
    if (mark && typeof mark.order === 'number') max = Math.max(max, mark.order);
  };
  Object.values(source.rules ?? {}).forEach(consider);
  Object.values(source.picks ?? {}).forEach(consider);
  Object.values(source.exclusions ?? {}).forEach(consider);
  Object.values(source.sectionExclusions ?? {}).forEach(consider);
  return max + 1;
}

export function serializeBundle(bundle: Omit<SavedBundle, 'schema' | 'savedAt'>): string {
  const payload: SavedBundle = {
    schema: 1,
    savedAt: new Date().toISOString(),
    ...bundle,
  };
  return JSON.stringify(payload);
}

export function parseBundle(raw: string): SavedBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('保存文件不是有效的 JSON。');
  }
  const bundle = parsed as Partial<SavedBundle>;
  if (!bundle || bundle.schema !== 1) throw new Error('不是本工具保存的草稿文件（缺少 schema: 1）。');
  if (bundle.textbookVersion !== 1 && bundle.textbookVersion !== 2) {
    throw new Error('草稿引用了未知的课本版本。');
  }
  const drafts = bundle.drafts;
  if (!drafts || !drafts.A || !drafts.B) throw new Error('草稿文件缺少 A / B 两份草稿。');
  return {
    schema: 1,
    savedAt: typeof bundle.savedAt === 'string' ? bundle.savedAt : '',
    textbookVersion: bundle.textbookVersion,
    activeDraft: bundle.activeDraft === 'B' ? 'B' : 'A',
    drafts: {
      A: { name: String(drafts.A.name ?? '草稿 A'), state: sanitizeDraft(drafts.A.state) },
      B: { name: String(drafts.B.name ?? '草稿 B'), state: sanitizeDraft(drafts.B.state) },
    },
  };
}

export function loadBundle(storage: StorageLike = localStorage): SavedBundle | null {
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    return parseBundle(raw);
  } catch {
    return null;
  }
}

export function saveBundle(
  bundle: Omit<SavedBundle, 'schema' | 'savedAt'>,
  storage: StorageLike = localStorage,
): SavedBundle {
  const serialized = serializeBundle(bundle);
  storage.setItem(STORAGE_KEY, serialized);
  return JSON.parse(serialized) as SavedBundle;
}

export function clearStoredBundle(storage: StorageLike = localStorage): void {
  storage.removeItem(STORAGE_KEY);
}
