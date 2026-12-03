import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { NamedVersion, PersistedState, ProofData, SegmentKey, Align } from './types';
import { STORAGE_KEY, loadState, mergeVersions } from './storage';
import { Action, initState, isDraftDirty, persist, reducer } from './store';

export interface RemoteChangeNotice {
  /** 对端刚保存/更新过的版本 */
  changedVersions: NamedVersion[];
  /** 对端整份版本表（“加载另一边的稿”用的就是它） */
  remoteVersions: NamedVersion[];
  receivedAt: number;
}

export interface ProofStore {
  state: PersistedState;
  dispatch: React.Dispatch<Action>;
  dirty: boolean;
  remoteNotice: RemoteChangeNotice | null;
  dismissRemoteNotice: () => void;
  /** 加载另一边的整份版本表（不会动当前标签的草稿） */
  adoptRemoteVersions: () => void;
  editSegment: (key: SegmentKey, text: string) => void;
  setAlign: (key: SegmentKey, align: Align) => void;
  replaceDraft: (proof: ProofData) => void;
}

export function useProofStore(): ProofStore {
  const [state, dispatch] = useReducer(reducer, undefined, initState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [remoteNotice, setRemoteNotice] = useReducer(
    (_: RemoteChangeNotice | null, next: RemoteChangeNotice | null) => next,
    null,
  );

  // 草稿自动保存：状态一变就整份落盘，并按是否有未保存编辑打标
  useEffect(() => {
    const dirty = isDraftDirty(state);
    const toPersist: PersistedState = { ...state, closedWithUnsaved: dirty };
    persist(toPersist);
    stateRef.current = toPersist;
  }, [state]);

  // 离开页面时再兜底写一次，确保 closedWithUnsaved 准确
  useEffect(() => {
    const write = () => {
      const current = stateRef.current;
      const dirty = isDraftDirty(current);
      persist({ ...current, closedWithUnsaved: dirty });
    };
    window.addEventListener('beforeunload', write);
    window.addEventListener('pagehide', write);
    return () => {
      window.removeEventListener('beforeunload', write);
      window.removeEventListener('pagehide', write);
    };
  }, []);

  // 多标签同步：storage 事件按规范只会在“别的标签”触发，本标签不会收到自己的写入
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY || !e.newValue) return;
      let remote: PersistedState;
      try {
        remote = JSON.parse(e.newValue) as PersistedState;
      } catch {
        return;
      }
      const local = stateRef.current;
      const { merged, changedIds } = mergeVersions(local.versions, remote.versions);
      const changedVersions = merged.filter((v) => changedIds.includes(v.id));
      if (changedVersions.length === 0 && merged.length === local.versions.length) return;
      // 只合并命名校样，草稿是本标签私有工作区，绝不覆盖正在打的字
      dispatch({ type: 'setVersions', versions: merged });
      setRemoteNotice({
        changedVersions,
        remoteVersions: remote.versions,
        receivedAt: Date.now(),
      });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const dismissRemoteNotice = useCallback(() => setRemoteNotice(null), []);

  const adoptRemoteVersions = useCallback(() => {
    setRemoteNotice(null);
    // 以最新 localStorage 为准再合并一次，避免 notice 之后又有新写入
    const latest = loadState();
    const { merged } = mergeVersions(stateRef.current.versions, latest.versions);
    dispatch({ type: 'setVersions', versions: merged });
  }, []);

  const editSegment = useCallback(
    (key: SegmentKey, text: string) => dispatch({ type: 'editSegment', key, text }),
    [],
  );
  const setAlign = useCallback(
    (key: SegmentKey, align: Align) => dispatch({ type: 'setAlign', key, align }),
    [],
  );
  const replaceDraft = useCallback(
    (proof: ProofData) => dispatch({ type: 'replaceDraft', proof }),
    [],
  );

  const dirty = useMemo(() => isDraftDirty(state), [state]);

  return {
    state,
    dispatch,
    dirty,
    remoteNotice,
    dismissRemoteNotice,
    adoptRemoteVersions,
    editSegment,
    setAlign,
    replaceDraft,
  };
}
