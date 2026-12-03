import type { Align, NamedVersion, PersistedState, ProofData, SegmentKey } from './types';
import { cloneProof, loadState, makeId, nowTs, proofsEqual, saveState } from './storage';
import { emptyProof } from './layout';

export type Action =
  | { type: 'editSegment'; key: SegmentKey; text: string }
  | { type: 'setAlign'; key: SegmentKey; align: Align }
  | { type: 'replaceDraft'; proof: ProofData }
  | { type: 'saveVersion'; name: string }
  | { type: 'updateVersion'; id: string; name?: string; proof?: ProofData }
  | { type: 'deleteVersion'; id: string }
  | { type: 'setVersions'; versions: NamedVersion[] }
  | { type: 'markResumeHandled' }
  | { type: 'markSaved'; versionId: string };

export function initState(): PersistedState {
  return loadState();
}

export function reducer(state: PersistedState, action: Action): PersistedState {
  switch (action.type) {
    case 'editSegment': {
      const draft = cloneProof(state.draft);
      draft[action.key].text = action.text;
      return { ...state, draft };
    }
    case 'setAlign': {
      const draft = cloneProof(state.draft);
      draft[action.key].align = action.align;
      return { ...state, draft };
    }
    case 'replaceDraft':
      return { ...state, draft: cloneProof(action.proof) };
    case 'saveVersion': {
      const ts = nowTs();
      const version: NamedVersion = {
        id: makeId(),
        name: action.name.trim() || `校样 ${new Date(ts).toLocaleString('zh-CN')}`,
        createdAt: ts,
        updatedAt: ts,
        proof: cloneProof(state.draft),
      };
      return {
        ...state,
        versions: [...state.versions, version],
        lastSavedVersionId: version.id,
        savedSnapshot: cloneProof(state.draft),
        closedWithUnsaved: false,
      };
    }
    case 'updateVersion': {
      const versions = state.versions.map((v) =>
        v.id === action.id
          ? {
              ...v,
              name: action.name ?? v.name,
              proof: action.proof ? cloneProof(action.proof) : v.proof,
              updatedAt: nowTs(),
            }
          : v,
      );
      return { ...state, versions };
    }
    case 'deleteVersion':
      return { ...state, versions: state.versions.filter((v) => v.id !== action.id) };
    case 'setVersions':
      return { ...state, versions: action.versions };
    case 'markSaved':
      return {
        ...state,
        lastSavedVersionId: action.versionId,
        savedSnapshot: cloneProof(state.draft),
        closedWithUnsaved: false,
      };
    case 'markResumeHandled':
      return { ...state, closedWithUnsaved: false };
    default:
      return state;
  }
}

/** 草稿相对最近保存点是否有未保存编辑 */
export function isDraftDirty(state: PersistedState): boolean {
  if (!state.savedSnapshot) {
    // 没有保存过任何命名校样：只要草稿非空就算有编辑
    return !proofsEqual(state.draft, emptyProof());
  }
  return !proofsEqual(state.draft, state.savedSnapshot);
}

/** 每次 reducer 后整份落盘（组件层在 effect 中调用） */
export function persist(state: PersistedState): void {
  saveState(state);
}
