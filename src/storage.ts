import type { NamedVersion, PersistedState, ProofData } from './types';
import { emptyProof } from './layout';

/** 全部数据放在一个键下，storage 事件以整份状态为准，避免多键并发覆盖 */
export const STORAGE_KEY = 'medal-proof-state-v1';
/** 本标签最近一次写入的时间戳，用来在 storage 事件里区分“别人写的” */
export const LAST_WRITE_KEY = 'medal-proof-last-write-v1';

export function nowTs(): number {
  return Date.now();
}

export function makeId(): string {
  return `v_${Math.random().toString(36).slice(2, 9)}_${nowTs().toString(36)}`;
}

export function cloneProof(proof: ProofData): ProofData {
  return {
    title: { ...proof.title },
    signature: { ...proof.signature },
    ring: { ...proof.ring },
  };
}

export function proofsEqual(a: ProofData, b: ProofData): boolean {
  return (
    a.title.text === b.title.text &&
    a.title.align === b.title.align &&
    a.signature.text === b.signature.text &&
    a.signature.align === b.signature.align &&
    a.ring.text === b.ring.text &&
    a.ring.align === b.ring.align
  );
}

function seedState(): PersistedState {
  const base = emptyProof();
  // 内置样例：一份外圈超长（窄边必放不下）、一份旧版没有署名
  const longRing =
    '二〇二六年度先进集体暨劳动模范表彰活动纪念章特别定制版';
  const vLong: NamedVersion = {
    id: makeId(),
    name: '外圈超长样例',
    createdAt: nowTs() - 2000,
    updatedAt: nowTs() - 2000,
    proof: {
      title: { text: '年度先进\n集体表彰', align: 'center' },
      signature: { text: '职工文体协会', align: 'center' },
      ring: { text: longRing, align: 'center' },
    },
  };
  const vNoSig: NamedVersion = {
    id: makeId(),
    name: '无署名旧版样例',
    createdAt: nowTs() - 1000,
    updatedAt: nowTs() - 1000,
    proof: {
      title: { text: '荣誉纪念', align: 'center' },
      signature: { text: '', align: 'center' },
      ring: { text: '职工文体协会监制', align: 'center' },
    },
  };
  return {
    draft: cloneProof(base),
    draftSavedAt: nowTs(),
    lastSavedVersionId: null,
    savedSnapshot: null,
    closedWithUnsaved: false,
    versions: [vLong, vNoSig],
  };
}

export function loadState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return seedState();
    const parsed = JSON.parse(raw) as PersistedState;
    if (!parsed.versions || !parsed.draft) return seedState();
    return parsed;
  } catch {
    return seedState();
  }
}

/** 整份落盘，并记录本标签写入时间，供 storage 事件过滤自己 */
export function saveState(state: PersistedState): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  localStorage.setItem(LAST_WRITE_KEY, String(nowTs()));
}

/**
 * 把另一个标签写入的版本列表合并进来。
 * 草稿是本标签的私有工作区，绝不覆盖；只合并命名校样。
 * 以 id 为准：同 id 取 updatedAt 更新的一方；对端列表里没有的 id 视为对端已删除。
 * 触发 storage 事件的整表总是对端的最新状态，故直接以对端列表为基准合并。
 */
export function mergeVersions(
  local: NamedVersion[],
  remote: NamedVersion[],
): { merged: NamedVersion[]; changedIds: string[] } {
  const localById = new Map(local.map((v) => [v.id, v]));
  const changedIds: string[] = [];
  const merged: NamedVersion[] = [];

  for (const remoteVersion of remote) {
    const localVersion = localById.get(remoteVersion.id);
    if (!localVersion) {
      // 对端新建
      merged.push(remoteVersion);
      changedIds.push(remoteVersion.id);
    } else if (remoteVersion.updatedAt > localVersion.updatedAt) {
      merged.push(remoteVersion);
      changedIds.push(remoteVersion.id);
    } else {
      merged.push(localVersion);
    }
  }
  // 本标签独有的版本：对端没有，视为对端删除，接受删除（以对端最新整表为准）
  return { merged, changedIds };
}

export function describeVersion(v: NamedVersion): string {
  return `${v.name}（${new Date(v.updatedAt).toLocaleString('zh-CN')}）`;
}
