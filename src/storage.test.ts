import { beforeEach, describe, expect, it } from 'vitest';
import { STORAGE_KEY, loadState, makeId, mergeVersions, proofsEqual, saveState } from './storage';
import { emptyProof } from './layout';
import type { NamedVersion, PersistedState } from './types';
import { isDraftDirty, reducer } from './store';

function version(id: string, name: string, updatedAt: number): NamedVersion {
  return { id, name, createdAt: updatedAt, updatedAt, proof: emptyProof() };
}

function baseState(): PersistedState {
  return {
    draft: emptyProof(),
    draftSavedAt: 1000,
    lastSavedVersionId: null,
    savedSnapshot: null,
    closedWithUnsaved: false,
    versions: [],
  };
}

describe('storage 持久化与多标签合并', () => {
  beforeEach(() => localStorage.clear());

  it('首次加载得到内置样例：外圈超长 + 无署名旧版', () => {
    const state = loadState();
    expect(state.versions).toHaveLength(2);
    const long = state.versions.find((v) => v.name.includes('超长'))!;
    const noSig = state.versions.find((v) => v.name.includes('无署名'))!;
    expect(long.proof.ring.text.length).toBeGreaterThan(18);
    expect(noSig.proof.signature.text).toBe('');
  });

  it('整份状态可往返存取', () => {
    const state = baseState();
    state.versions = [version(makeId(), '一稿', 1)];
    saveState(state);
    const loaded = loadState();
    expect(loaded.versions).toHaveLength(1);
    expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
  });

  it('合并时对端更新过的版本以 updatedAt 新者胜出', () => {
    const local = [version('a', '旧名', 100)];
    const remote = [{ ...version('a', '新名', 200) }];
    const { merged, changedIds } = mergeVersions(local, remote);
    expect(merged[0].name).toBe('新名');
    expect(changedIds).toEqual(['a']);
  });

  it('对端新建的版本进入合并结果，对端没有的本地版本视为删除', () => {
    const local = [version('a', '甲', 100), version('b', '乙', 100)];
    const remote = [version('a', '甲', 100), version('c', '丙', 100)];
    const { merged } = mergeVersions(local, remote);
    const ids = merged.map((v) => v.id).sort();
    expect(ids).toEqual(['a', 'c']);
  });

  it('草稿脏判定：有快照后按内容差异，无快照时非空即脏', () => {
    const state = baseState();
    expect(isDraftDirty(state)).toBe(false);
    const edited = reducer(state, { type: 'editSegment', key: 'title', text: '新字' });
    expect(isDraftDirty(edited)).toBe(true);

    const saved = reducer(edited, { type: 'saveVersion', name: '一稿' });
    expect(isDraftDirty(saved)).toBe(false);
    const editedAgain = reducer(saved, { type: 'setAlign', key: 'title', align: 'left' });
    expect(isDraftDirty(editedAgain)).toBe(true);
  });

  it('proofsEqual 同时比较文字与对齐', () => {
    const a = emptyProof();
    const b = emptyProof();
    expect(proofsEqual(a, b)).toBe(true);
    b.title.align = 'right';
    expect(proofsEqual(a, b)).toBe(false);
  });

  it('replaceDraft 不影响命名校样列表（跨标签草稿隔离的单元保障）', () => {
    const state = baseState();
    state.versions = [version('a', '甲', 1)];
    const next = reducer(state, {
      type: 'replaceDraft',
      proof: { ...emptyProof(), title: { text: '另一标签草稿', align: 'center' } },
    });
    expect(next.versions).toHaveLength(1);
    expect(next.draft.title.text).toBe('另一标签草稿');
  });
});
