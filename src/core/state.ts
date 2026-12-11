// 导航状态 + URL hash 编解码 + localStorage 持久化与校验。
// 设计原则：
//  - 状态里所有节点引用都是 canonical id；恢复时用 RecordIndex 逐一校验，失效即丢弃；
//  - hash 是可分享的稳定直达链接（#/r/CAL-000013 摘要直达，#/g/CAL-000013 图形直达）；
//  - localStorage 只保存“最近一次有效状态”，写入前不做臆造，读取后必须校验。

import type { RelationTypeId, StatusFilter } from './types';
import { RELATION_TYPE_ORDER } from './relations';
import type { RecordIndex } from './identity';

export interface CameraState {
  x: number;
  y: number;
  k: number;
}

export interface GraphPersistState {
  focusId: string;
  /** 用户手动展开的节点分支（其余节点只显示默认邻域）；再次点击徽标即折叠 */
  expanded: string[];
  camera: CameraState | null;
  hiddenTypes: RelationTypeId[];
}

export interface ConsoleState {
  selectedId: string | null;
  query: string;
  status: StatusFilter;
  batch: string;
  graphOpen: boolean;
  graph: GraphPersistState | null;
  theme: 'light' | 'dark';
}

export const STORAGE_KEY = 'lineage-inspector:state:v1';

export const DEFAULT_STATE: ConsoleState = {
  selectedId: null,
  query: '',
  status: 'all',
  batch: 'all',
  graphOpen: false,
  graph: null,
  theme: 'light',
};

export type RouteMode = 'summary' | 'graph';

export interface ParsedRoute {
  mode: RouteMode;
  /** 路径中的稳定标识（#/r/<id> 或 #/g/<id>）；可能是外部传入的无效值 */
  pathId: string | null;
  query: string;
  status: StatusFilter;
  batch: string;
  expanded: string[];
  camera: CameraState | null;
  hiddenTypes: RelationTypeId[];
}

const STATUS_VALUES: StatusFilter[] = ['all', 'valid', 'due-soon', 'expired', 'revised'];

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function parseCamera(raw: string | null): CameraState | null {
  if (!raw) return null;
  const parts = raw.split(',').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [x, y, k] = parts;
  if (k < 0.15 || k > 4) return null;
  if (Math.abs(x) > 1e6 || Math.abs(y) > 1e6) return null;
  return { x, y, k };
}

function parseTypeList(raw: string | null): RelationTypeId[] {
  if (!raw) return [];
  const out: RelationTypeId[] = [];
  for (const piece of raw.split(',')) {
    const t = piece.trim() as RelationTypeId;
    if (RELATION_TYPE_ORDER.includes(t) && !out.includes(t)) out.push(t);
  }
  return out;
}

/** 解析 location.hash；任何畸形输入都回退到摘要路由，不抛异常 */
export function parseHash(hash: string): ParsedRoute {
  const fallback: ParsedRoute = {
    mode: 'summary', pathId: null, query: '', status: 'all', batch: 'all',
    expanded: [], camera: null, hiddenTypes: [],
  };
  if (!hash || hash === '#' || hash === '#/') return fallback;
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  const [pathPart, queryPart = ''] = h.split('?');
  const segments = pathPart.split('/').filter(Boolean); // e.g. ['r','CAL-000013']
  const params = new URLSearchParams(queryPart);

  const statusRaw = params.get('st') ?? 'all';
  const status = (STATUS_VALUES.includes(statusRaw as StatusFilter) ? statusRaw : 'all') as StatusFilter;
  const batch = params.get('b') || 'all';
  const query = safeDecode(params.get('q') ?? '');
  const expanded = (params.get('e') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const camera = parseCamera(params.get('cam'));
  const hiddenTypes = parseTypeList(params.get('ht'));

  if (segments[0] === 'g' && segments[1]) {
    return { mode: 'graph', pathId: safeDecode(segments[1]), query, status, batch, expanded, camera, hiddenTypes };
  }
  if (segments[0] === 'r' && segments[1]) {
    return { mode: 'summary', pathId: safeDecode(segments[1]), query, status, batch, expanded, camera, hiddenTypes };
  }
  if (segments[0] === 'summary') {
    return { ...fallback, query, status, batch, expanded, camera, hiddenTypes };
  }
  return fallback;
}

function encodeCamera(cam: CameraState | null): string {
  if (!cam) return '';
  return `${Math.round(cam.x)},${Math.round(cam.y)},${cam.k.toFixed(3)}`;
}

/** 把状态序列化为 hash（不含 theme；主题只存 localStorage）。
 *  路由前缀：摘要直达 `#/r/<id>`，图形直达 `#/g/<id>`（与 parseHash 对齐）。 */
export function serializeHash(s: ConsoleState): string {
  const isGraph = s.graphOpen && s.graph;
  const prefix = isGraph ? 'g' : 'r';
  const id = isGraph ? s.graph!.focusId : s.selectedId;
  const params = new URLSearchParams();
  if (s.query) params.set('q', s.query);
  if (s.status !== 'all') params.set('st', s.status);
  if (s.batch !== 'all') params.set('b', s.batch);
  const g = s.graph;
  if (g) {
    if (g.expanded.length > 0) params.set('e', g.expanded.join(','));
    const cam = encodeCamera(g.camera);
    if (cam) params.set('cam', cam);
    if (g.hiddenTypes.length > 0) params.set('ht', g.hiddenTypes.join(','));
  }
  const qs = params.toString();
  const path = id ? `/${prefix}/${encodeURIComponent(id)}` : `/${prefix}`;
  return `#${path}${qs ? `?${qs}` : ''}`;
}

export function loadPersisted(): Partial<ConsoleState> | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ConsoleState>;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function savePersisted(s: ConsoleState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // 隐私模式 / 配额满：状态仍在内存与 hash 中工作
  }
}

export function clearPersisted(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export interface ValidationResult {
  state: ConsoleState;
  recovered: string[];
}

/**
 * 用数据集索引校验并归一化状态。任何引用了不存在记录的 id 都会被移除并记入 recovered，
 * 绝不把无效 id 交给视图。
 */
export function validateState(
  raw: Partial<ConsoleState> | null,
  index: RecordIndex,
  knownBatches: ReadonlySet<string>,
): ValidationResult {
  const recovered: string[] = [];
  const s: ConsoleState = { ...DEFAULT_STATE };
  if (!raw) return { state: s, recovered };

  if (typeof raw.query === 'string') s.query = raw.query.slice(0, 200);
  if (raw.status && STATUS_VALUES.includes(raw.status)) s.status = raw.status;
  if (typeof raw.batch === 'string' && (raw.batch === 'all' || knownBatches.has(raw.batch))) {
    s.batch = raw.batch;
  } else if (raw.batch && raw.batch !== 'all') {
    recovered.push(`batch:${raw.batch}`);
  }
  if (raw.theme === 'dark' || raw.theme === 'light') s.theme = raw.theme;

  if (index.has(raw.selectedId)) {
    s.selectedId = raw.selectedId;
  } else if (raw.selectedId != null) {
    recovered.push(`selected:${raw.selectedId}`);
  }

  if (raw.graph && typeof raw.graph === 'object') {
    const g = raw.graph;
    if (index.has(g.focusId)) {
      const rawExpanded = Array.isArray(g.expanded) ? g.expanded : [];
      const expanded = rawExpanded.filter((id): id is string => typeof id === 'string' && index.has(id));
      rawExpanded
        .filter((id) => typeof id === 'string' && !index.has(id))
        .forEach((id) => recovered.push(`expanded:${id}`));
      const hiddenTypes = Array.isArray(g.hiddenTypes)
        ? g.hiddenTypes.filter((t): t is RelationTypeId => RELATION_TYPE_ORDER.includes(t as RelationTypeId))
        : [];
      const camera = g.camera && Number.isFinite(g.camera.x) && Number.isFinite(g.camera.y) &&
        Number.isFinite(g.camera.k) && g.camera.k >= 0.15 && g.camera.k <= 4 ? g.camera : null;
      s.graph = { focusId: g.focusId, expanded, camera, hiddenTypes };
      // graphOpen 只有在图形焦点有效时才恢复
      s.graphOpen = raw.graphOpen === true;
    } else if (g.focusId != null) {
      recovered.push(`graph-focus:${g.focusId}`);
    }
  }
  return { state: s, recovered };
}
