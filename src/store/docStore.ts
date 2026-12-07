import { useSyncExternalStore } from 'react';
import { EQUIPMENTS, EQUIPMENT_NAMES, bodyFor, DocVersion } from '../data/fixtures';
import { Behavior, MockResponse, mockFetch, mockFetchScripted } from '../mock/server';

// ---------- 类型 ----------

export interface CacheEntry {
  id: string;
  pinned: boolean; // 课堂常用：换出时优先保留
  latest: DocVersion; // 本地持有的最新一版
  shown: DocVersion; // 当前正在给用户看的那一版（可能落后于 latest）
  checkedAt: number | null; // 最近一次向服务检查的时间
  lastUsed: number; // LRU 依据
  inflight: boolean;
  lastResult: string | null;
}

export type ReceiptKind = 'new' | 'same' | 'stale' | 'error' | 'offline';

export interface Receipt {
  issueSeq: number; // 发出顺序号
  arrivalSeq: number; // 到达顺序号
  id: string;
  at: number;
  kind: ReceiptKind;
  version?: number;
  applied: boolean;
  note: string;
}

export interface Eviction {
  id: string;
  name: string;
  version: number;
  at: number;
}

export interface State {
  online: boolean;
  currentId: string;
  entries: Record<string, CacheEntry>;
  receipts: Receipt[];
  evictions: Eviction[];
  behaviors: Record<string, Behavior>;
  serverVersions: Record<string, number>;
  triedCounts: Record<string, number>; // 界面发起的检查次数（含被去重的）
  sentCounts: Record<string, number>; // 实际发出的网络请求次数
  issueSeq: number;
  arrivalSeq: number;
  cardVisible: boolean;
}

// ---------- 常量 ----------

export const CACHE_LIMIT = 4; // 本地最多保留 4 份（器材共 5 台，必然触发换出）
const STORAGE_KEY = 'equip-swr-demo:v1';

// ---------- 状态初始化与持久化 ----------

function defaultState(): State {
  return {
    online: true,
    currentId: EQUIPMENTS[0].id,
    entries: {},
    receipts: [],
    evictions: [],
    behaviors: Object.fromEntries(EQUIPMENTS.map((e) => [e.id, 'normal' as Behavior])),
    serverVersions: Object.fromEntries(EQUIPMENTS.map((e) => [e.id, 1])),
    triedCounts: {},
    sentCounts: {},
    issueSeq: 0,
    arrivalSeq: 0,
    cardVisible: true,
  };
}

function loadState(): State {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const saved = JSON.parse(raw) as State;
    // inflight 是瞬态，刷新后一律复位
    for (const e of Object.values(saved.entries)) e.inflight = false;
    return { ...defaultState(), ...saved };
  } catch {
    return defaultState();
  }
}

let state: State = loadState();
const listeners = new Set<() => void>();

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 课堂演示忽略写入失败 */
  }
}

function setState(patch: Partial<State>) {
  state = { ...state, ...patch };
  persist();
  listeners.forEach((l) => l());
}

export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getState(): State {
  return state;
}

export function useDocState(): State {
  return useSyncExternalStore(subscribe, getState);
}

// ---------- 内部工具 ----------

const inflight = new Map<string, Promise<void>>();

const bump = (m: Record<string, number>, id: string) => ({ ...m, [id]: (m[id] ?? 0) + 1 });

function patchEntry(id: string, patch: Partial<CacheEntry>) {
  const entry = state.entries[id];
  if (!entry) return;
  setState({ entries: { ...state.entries, [id]: { ...entry, ...patch } } });
}

function pushReceipt(r: Omit<Receipt, 'arrivalSeq' | 'at'>) {
  const arrivalSeq = state.arrivalSeq + 1;
  const receipt: Receipt = { ...r, arrivalSeq, at: Date.now() };
  setState({ arrivalSeq, receipts: [receipt, ...state.receipts].slice(0, 50) });
}

// 本地条数上限：未标"课堂常用"的、最久没用的先换出
function enforceLimit() {
  const ids = Object.keys(state.entries);
  if (ids.length <= CACHE_LIMIT) return;
  const sorted = ids
    .map((id) => state.entries[id])
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? 1 : -1;
      return a.lastUsed - b.lastUsed;
    });
  const toEvict = sorted.slice(0, ids.length - CACHE_LIMIT);
  const entries = { ...state.entries };
  const evictions = [...state.evictions];
  for (const e of toEvict) {
    delete entries[e.id];
    evictions.unshift({
      id: e.id,
      name: EQUIPMENT_NAMES[e.id] ?? e.id,
      version: e.latest.version,
      at: Date.now(),
    });
  }
  setState({ entries, evictions: evictions.slice(0, 20) });
}

// 应答落地：所有回执（包括乱序演示的）都走这一个入口，版本守卫在这里
function applyResponse(id: string, res: MockResponse, issueSeq: number) {
  const now = Date.now();
  const entry = state.entries[id];

  if (res.status === 304) {
    pushReceipt({ issueSeq, id, kind: 'same', applied: true, note: '304 没改版，确认本地已是最新' });
    if (entry) patchEntry(id, { checkedAt: now, inflight: false, lastResult: '304 没改版' });
    return;
  }

  const v = res.version!;
  const body = res.body!;

  if (!entry) {
    const fresh: CacheEntry = {
      id,
      pinned: false,
      latest: body,
      shown: body,
      checkedAt: now,
      lastUsed: now,
      inflight: false,
      lastResult: `200 新载入 v${v}`,
    };
    setState({ entries: { ...state.entries, [id]: fresh } });
    pushReceipt({ issueSeq, id, kind: 'new', version: v, applied: true, note: `首次载入 v${v}` });
    enforceLimit();
    return;
  }

  // 版本守卫：迟到的旧回执不能覆盖本地已持有的更新版本
  if (v < entry.latest.version) {
    pushReceipt({
      issueSeq,
      id,
      kind: 'stale',
      version: v,
      applied: false,
      note: `迟到回执 v${v}，本地已持有 v${entry.latest.version}，已忽略`,
    });
    patchEntry(id, { checkedAt: now, inflight: false });
    return;
  }

  if (v === entry.latest.version) {
    pushReceipt({ issueSeq, id, kind: 'same', version: v, applied: true, note: `200 全量，版本未变 (v${v})` });
    patchEntry(id, { checkedAt: now, inflight: false, lastResult: `200 版本未变 (v${v})` });
    return;
  }

  // 收到了更新的版本：先存进缓存；正在阅读的不自动换稿，等用户决定
  const viewing = state.currentId === id;
  const next: CacheEntry = {
    ...entry,
    latest: body,
    shown: viewing ? entry.shown : body,
    checkedAt: now,
    inflight: false,
    lastResult: `200 新稿 v${v}`,
  };
  setState({ entries: { ...state.entries, [id]: next } });
  pushReceipt({
    issueSeq,
    id,
    kind: 'new',
    version: v,
    applied: true,
    note: viewing ? `新稿 v${v} 已缓存，正在阅读 v${entry.shown.version}，待确认后切换` : `后台更新到 v${v}`,
  });
}

// ---------- 对外动作 ----------

// 发起一次检查。同一器材在途请求只发一次，目录页、小卡片等调用方共享结果；
// 任何调用方离开界面都不会取消请求，其余调用方照常拿到结果。
export function revalidate(id: string): Promise<void> {
  setState({ triedCounts: bump(state.triedCounts, id) });

  const existing = inflight.get(id);
  if (existing) return existing;

  if (!state.online) {
    pushReceipt({ issueSeq: state.issueSeq, id, kind: 'offline', applied: false, note: '离线：未发出请求，沿用本地留存' });
    patchEntry(id, { lastResult: '离线，沿用留存' });
    return Promise.resolve();
  }

  const entry = state.entries[id];
  const issueSeq = state.issueSeq + 1;
  setState({ issueSeq, sentCounts: bump(state.sentCounts, id) });
  patchEntry(id, { inflight: true });

  const p = mockFetch(id, entry?.latest.version ?? null, state.behaviors[id], state.serverVersions[id])
    .then((res) => {
      setState({ serverVersions: { ...state.serverVersions, [id]: res.newServerVersion } });
      applyResponse(id, res, issueSeq);
    })
    .catch((err: Error) => {
      pushReceipt({ issueSeq, id, kind: 'error', applied: false, note: `请求失败：${err.message}，沿用本地留存` });
      patchEntry(id, { inflight: false, lastResult: '失败，沿用留存' });
    })
    .finally(() => {
      inflight.delete(id);
    });

  inflight.set(id, p);
  return p;
}

// 界面选中某台器材：记录 LRU、触发一次 SWR 检查。
// 缓存按器材 id 建键，切换器材后迟到的回复只会写回它自己的条目，
// 不会落到当前正在看的器材上。
export function view(id: string) {
  const entry = state.entries[id];
  if (entry) {
    setState({ currentId: id, entries: { ...state.entries, [id]: { ...entry, lastUsed: Date.now() } } });
  } else {
    setState({ currentId: id });
  }
  void revalidate(id);
}

// 用户确认：把正在阅读的稿换成已缓存的新稿
export function applyUpdate(id: string) {
  const entry = state.entries[id];
  if (!entry || entry.shown.version >= entry.latest.version) return;
  patchEntry(id, { shown: entry.latest, lastResult: `已换到 v${entry.latest.version}` });
}

export function togglePin(id: string) {
  const entry = state.entries[id];
  if (entry) patchEntry(id, { pinned: !entry.pinned });
}

export function setBehavior(id: string, behavior: Behavior) {
  setState({ behaviors: { ...state.behaviors, [id]: behavior } });
}

export function toggleCard() {
  setState({ cardVisible: !state.cardVisible });
}

// 网络恢复：对所有本地留存跟进检查一遍
export function setOnline(online: boolean) {
  setState({ online });
  if (online) {
    for (const id of Object.keys(state.entries)) void revalidate(id);
    if (!state.entries[state.currentId]) void revalidate(state.currentId);
  }
}

// 被换出后的重新载入
export function reload(id: string) {
  void revalidate(id);
}

// 一键演示：读旧稿期间两份回执顺序相反。
// 模拟"自动跟进检查"与"手动再查一次"撞车：R1 先发但慢（带回 vN+1），
// R2 后发但快（带回 vN+2）。到达顺序与发出顺序相反，
// 版本守卫保证迟到的旧回执不会把新稿顶掉。刷新后缓存与可见版本仍一致（已持久化）。
export function demoReversedReceipts() {
  const id = state.currentId;
  const entry = state.entries[id];
  if (!entry || !state.online) return;

  const base = state.serverVersions[id];
  const v1 = base + 1;
  const v2 = base + 2;
  const s1 = state.issueSeq + 1;
  const s2 = state.issueSeq + 2;

  setState({
    issueSeq: s2,
    serverVersions: { ...state.serverVersions, [id]: v2 },
    triedCounts: { ...state.triedCounts, [id]: (state.triedCounts[id] ?? 0) + 2 },
    sentCounts: { ...state.sentCounts, [id]: (state.sentCounts[id] ?? 0) + 2 },
  });
  patchEntry(id, { inflight: true });

  // R1：先发出，1800ms 后才到（带回旧一点的 v1）
  void mockFetchScripted(id, v1, 1800).then((res) => applyResponse(id, res, s1));
  // R2：后发出，400ms 就到（带回更新的 v2）
  void mockFetchScripted(id, v2, 400).then((res) => applyResponse(id, res, s2));
}

export function resetAll() {
  localStorage.removeItem(STORAGE_KEY);
  inflight.clear();
  state = defaultState();
  persist();
  listeners.forEach((l) => l());
}

export { bodyFor };
