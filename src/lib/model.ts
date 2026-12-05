// 纯逻辑层: 状态变更、拖拽落点解析(含锁定封面阻挡吸附)、顺序差异、
// 公共组增删图片后的继承审计、导出/导入校验。不依赖 React / DOM。
import type {
  ExhibitionState,
  Group,
  Photo,
  ProfileId,
  WideSpec,
  NarrowSpec,
} from '../types';
import type { AuditItem, OrderDiffEntry } from './model-types';
import { NEW_PHOTO_COLORS, defaultWideSpec, defaultNarrowSpec } from '../data/sample';
import { SPAN_LIMITS } from '../types';

export { SPAN_LIMITS };

let uidCounter = 0;
export function uid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter}-${Math.random().toString(36).slice(2, 7)}`;
}

export const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v));

export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export function getGroup(state: ExhibitionState, groupId: string): Group | undefined {
  return state.groups.find((g) => g.id === groupId);
}

export function getPhoto(group: Group, photoId: string): Photo | undefined {
  return group.photos.find((p) => p.id === photoId);
}

/** 宽屏实际展示的封面: 指定封面仍存在则用它, 否则回退第一张(审计会标红) */
export function resolveWideCover(group: Group, spec: WideSpec): Photo | undefined {
  if (spec.coverPhotoId) {
    const p = getPhoto(group, spec.coverPhotoId);
    if (p) return p;
  }
  return group.photos[0];
}

/** 宽屏渲染顺序: 封面在前(视觉重点), 其余按公共浏览顺序 */
export function wideRenderPhotos(group: Group, spec: WideSpec): Photo[] {
  const cover = resolveWideCover(group, spec);
  if (!cover) return [];
  const rest = group.photos.filter((p) => p.id !== cover.id);
  return [cover, ...rest];
}

/** 该组在指定版面中是否为「固定封面锚点」(仅宽屏的锁定封面组) */
export function isPinnedGroup(state: ExhibitionState, profileId: ProfileId, groupId: string): boolean {
  if (profileId !== 'wide') return false;
  const g = getGroup(state, groupId);
  return Boolean(g?.lockedCoverPhotoId);
}

// ---------------------------------------------------------------------------
// 状态变更(全部返回新状态, 配合 undo/redo)
// ---------------------------------------------------------------------------

function mapGroups(state: ExhibitionState, fn: (gs: Group[]) => Group[]): ExhibitionState {
  return { ...state, groups: fn(state.groups) };
}

function updateWide(state: ExhibitionState, fn: (p: ExhibitionState['wide']) => ExhibitionState['wide']): ExhibitionState {
  return { ...state, wide: fn(state.wide) };
}

function updateNarrow(state: ExhibitionState, fn: (p: ExhibitionState['narrow']) => ExhibitionState['narrow']): ExhibitionState {
  return { ...state, narrow: fn(state.narrow) };
}

/** 统一更新某个版面的顺序与「是否临时改组」标记 */
function withProfileOrder(state: ExhibitionState, profileId: ProfileId, order: string[]): ExhibitionState {
  const orderCustomized = !sameOrder(order, state.commonOrder);
  if (profileId === 'wide') return { ...state, wide: { ...state.wide, order, orderCustomized } };
  return { ...state, narrow: { ...state.narrow, order, orderCustomized } };
}

export function addPhoto(state: ExhibitionState, groupId: string): ExhibitionState {
  const group = getGroup(state, groupId);
  if (!group) return state;
  const no = group.photos.reduce((m, p) => Math.max(m, p.no), 0) + 1;
  const color = NEW_PHOTO_COLORS[(group.photos.length + no) % NEW_PHOTO_COLORS.length];
  const photo: Photo = { id: uid('ph'), no, title: group.title, color };
  return mapGroups(state, (gs) =>
    gs.map((g) => (g.id === groupId ? { ...g, photos: [...g.photos, photo] } : g)),
  );
}

/** 撤掉一张图。刻意保留失效的封面引用, 交给继承审计标出「需核对」 */
export function removePhoto(state: ExhibitionState, groupId: string, photoId: string): ExhibitionState {
  const group = getGroup(state, groupId);
  if (!group || group.photos.length <= 1) return state;
  return mapGroups(state, (gs) =>
    gs.map((g) =>
      g.id === groupId ? { ...g, photos: g.photos.filter((p) => p.id !== photoId) } : g,
    ),
  );
}

export function renameGroup(state: ExhibitionState, groupId: string, title: string): ExhibitionState {
  const t = title.trim() || '未命名组';
  return mapGroups(state, (gs) =>
    gs.map((g) =>
      g.id === groupId ? { ...g, title: t, photos: g.photos.map((p) => ({ ...p, title: t })) } : g,
    ),
  );
}

export function setWideSpec(
  state: ExhibitionState,
  groupId: string,
  patch: Partial<WideSpec>,
): ExhibitionState {
  const fallback = defaultWideSpec(getGroup(state, groupId) ?? state.groups[0]);
  return updateWide(state, (p) => ({
    ...p,
    specs: {
      ...p.specs,
      [groupId]: { ...(p.specs[groupId] ?? fallback), ...patch },
    },
  }));
}

export function setNarrowSpec(
  state: ExhibitionState,
  groupId: string,
  patch: Partial<NarrowSpec>,
): ExhibitionState {
  return updateNarrow(state, (p) => ({
    ...p,
    specs: {
      ...p.specs,
      [groupId]: { ...(p.specs[groupId] ?? defaultNarrowSpec()), ...patch },
    },
  }));
}

/** 宽屏改选封面(锁定封面组不允许) */
export function setWideCover(state: ExhibitionState, groupId: string, photoId: string): ExhibitionState {
  const g = getGroup(state, groupId);
  if (!g || g.lockedCoverPhotoId) return state;
  return setWideSpec(state, groupId, { coverPhotoId: photoId });
}

/** 核对流程中: 为被撤除的锁定封面重新指定一张并重新锁定 */
export function relockCover(state: ExhibitionState, groupId: string, photoId: string): ExhibitionState {
  return mapGroups(
    setWideSpec(state, groupId, { coverPhotoId: photoId }),
    (gs) => gs.map((g) => (g.id === groupId ? { ...g, lockedCoverPhotoId: photoId } : g)),
  );
}

export function unlockCover(state: ExhibitionState, groupId: string): ExhibitionState {
  return mapGroups(state, (gs) =>
    gs.map((g) => (g.id === groupId ? { ...g, lockedCoverPhotoId: undefined } : g)),
  );
}

/** 把某版面顺序恢复为共同布局顺序 */
export function resetProfileOrder(state: ExhibitionState, profileId: ProfileId): ExhibitionState {
  if (profileId === 'wide') return { ...state, wide: { ...state.wide, order: [...state.commonOrder], orderCustomized: false } };
  return { ...state, narrow: { ...state.narrow, order: [...state.commonOrder], orderCustomized: false } };
}

// ---------------------------------------------------------------------------
// 拖拽落点解析
//
// 坐标约定: 渲染列表有 n 张卡片, 指针命中得到 rawGap ∈ [0, n],
// rawGap=k 表示指针位于「当前第 k 张卡片之前」(k=0 最前, k=n 最后)。
// 拖拽中的源卡片仍在列表里, 先按移除语义换算成插入位 k。
// 宽屏锁定封面是固定锚点: 若移动会把它挤离原槽位, 则吸附到最近合法位置。
// ---------------------------------------------------------------------------

export interface DropResolution {
  /** 指针原始间隙 */
  rawIndicator: number;
  /** 拖动指示线应画在当前列表的哪个间隙(0..n) */
  gap: number;
  /** 移除源卡片后的插入下标(0..n-1) */
  targetK: number;
  /** 提交后的新顺序 */
  newOrder: string[];
  /** 顺序是否真的变化 */
  changed: boolean;
  /** 是否被固定封面阻挡并发生吸附 */
  blocked: boolean;
  pinnedGroupId?: string;
  /** 给工作人员看的提示 */
  message?: string;
}

function spliceMove(order: string[], from: number, insertAt: number): string[] {
  const next = [...order];
  const [moved] = next.splice(from, 1);
  next.splice(clamp(insertAt, 0, next.length), 0, moved);
  return next;
}

export function resolveDrop(
  state: ExhibitionState,
  profileId: ProfileId,
  draggedId: string,
  rawIndicator: number,
): DropResolution {
  const profile = state[profileId];
  const order = profile.order;
  const n = order.length;
  const from = order.indexOf(draggedId);
  const rawGap = clamp(Math.round(rawIndicator), 0, n);

  if (from < 0) {
    return { rawIndicator: rawGap, gap: rawGap, targetK: rawGap, newOrder: [...order], changed: false, blocked: false };
  }

  // 当前间隙 -> 移除源卡片后的插入位
  let k = from < rawGap ? rawGap - 1 : rawGap;
  k = clamp(k, 0, n - 1);
  let newOrder = spliceMove(order, from, k);

  const pinned = state.groups.find(
    (g) => g.lockedCoverPhotoId && order.includes(g.id),
  );
  const pinnedId = pinned?.id;

  if (pinnedId && draggedId !== pinnedId && profileId === 'wide') {
    const pinIndex = order.indexOf(pinnedId);
    if (newOrder.indexOf(pinnedId) !== pinIndex) {
      // 固定封面会被挤动 -> 求最近的合法插入位
      const reduced = order.filter((id) => id !== draggedId);
      const pr = reduced.indexOf(pinnedId);
      let legalK: number;
      if (from > pinIndex) {
        // 拖的是封面之后的组: 必须插到封面之后(k > pr)
        legalK = clamp(k, pr + 1, n - 1);
      } else {
        // 拖的是封面之前的组(样例中不存在, 保持通用): 必须留在封面之前
        legalK = clamp(k, 0, pr);
      }
      k = legalK;
      newOrder = spliceMove(order, from, k);
      // 还原成当前列表坐标的指示间隙
      const gap = k <= from ? k : k + 1;
      const positionLabel = k + 1;
      return {
        rawIndicator: rawGap,
        gap,
        targetK: k,
        newOrder,
        changed: !sameOrder(newOrder, order),
        blocked: true,
        pinnedGroupId: pinnedId,
        message: `锁定封面《${pinned!.title}》固定在第 ${pinIndex + 1} 位, 该位置不能被占用; 已吸附到最近的可放位置(第 ${positionLabel} 位, 封面${from > pinIndex ? '之后' : '之前'})`,
      };
    }
  }

  return {
    rawIndicator: rawGap,
    gap: rawGap,
    targetK: k,
    newOrder,
    changed: !sameOrder(newOrder, order),
    blocked: false,
  };
}

/** 指针抬起时提交一次拖拽 */
export function commitDrop(
  state: ExhibitionState,
  profileId: ProfileId,
  draggedId: string,
  rawIndicator: number,
): { state: ExhibitionState; resolution: DropResolution } {
  const resolution = resolveDrop(state, profileId, draggedId, rawIndicator);
  if (!resolution.changed) return { state, resolution };
  return { state: withProfileOrder(state, profileId, resolution.newOrder), resolution };
}

export interface AdjacentMoveResult {
  state: ExhibitionState;
  blocked?: string;
  moved: boolean;
}

/** 键盘/按钮: 把一组与相邻组交换位置(Alt+方向键 / 上移下移按钮) */
export function moveGroupAdjacent(
  state: ExhibitionState,
  profileId: ProfileId,
  groupId: string,
  dir: -1 | 1,
): AdjacentMoveResult {
  const profile = state[profileId];
  const order = [...profile.order];
  const from = order.indexOf(groupId);
  if (from < 0) return { state, moved: false };
  const to = from + dir;
  if (to < 0) return { state, moved: false, blocked: '已经是第一位' };
  if (to >= order.length) return { state, moved: false, blocked: '已经是最后一位' };

  const pinnedId =
    profileId === 'wide'
      ? state.groups.find((g) => g.lockedCoverPhotoId && order.includes(g.id))?.id
      : undefined;
  if (groupId === pinnedId) {
    return { state, moved: false, blocked: '锁定封面组位置固定, 不能移动' };
  }
  if (pinnedId) {
    const pinIndex = order.indexOf(pinnedId);
    if (to === pinIndex) {
      const pinGroup = getGroup(state, pinnedId);
      return {
        state,
        moved: false,
        blocked: `第 ${pinIndex + 1} 位是锁定封面《${pinGroup?.title ?? ''}》的固定位置, 不能越过; 最近可放位置是封面之后`,
      };
    }
  }

  [order[from], order[to]] = [order[to], order[from]];
  return { state: withProfileOrder(state, profileId, order), moved: true };
}

// ---------------------------------------------------------------------------
// 顺序差异(某版面 vs 共同布局)
// ---------------------------------------------------------------------------

export function diffOrders(state: ExhibitionState, profileId: ProfileId): OrderDiffEntry[] {
  const actual = state[profileId].order;
  return actual.map((groupId, to) => {
    const from = state.commonOrder.indexOf(groupId);
    const group = getGroup(state, groupId);
    return {
      groupId,
      title: group?.title ?? groupId,
      from,
      to,
      delta: from < 0 ? null : to - from,
      moved: from !== to,
    };
  });
}

// ---------------------------------------------------------------------------
// 公共组增删图片后的继承审计
// 规则:
//  - 宽屏特殊摆法显式引用封面照片 id / 锁定封面 id, 引用失效 => 需人工核对;
//    角色化的列宽摆法不绑定具体新图, 增删后自动回流 => 可继承。
//  - 窄屏只按浏览顺序 + 列数排版, 不绑定单张照片坐标 => 始终可继承。
// ---------------------------------------------------------------------------

export function auditState(state: ExhibitionState): AuditItem[] {
  const items: AuditItem[] = [];

  for (const group of state.groups) {
    const wideSpec = state.wide.specs[group.id] ?? defaultWideSpec(group);

    // ---- 宽屏 ----
    if (group.lockedCoverPhotoId && !getPhoto(group, group.lockedCoverPhotoId)) {
      items.push({
        key: `wide:${group.id}:locked-cover-missing`,
        profileId: 'wide',
        groupId: group.id,
        status: 'review',
        kind: 'cover-missing',
        title: `宽屏 ·《${group.title}》锁定封面已撤除`,
        detail: `公共组里被锁定的封面照片已不存在, 宽屏第 1 位的固定封面锚点失去依据。需要重新指定封面(或解除锁定), 该尺寸不能自动继承。`,
      });
    } else if (wideSpec.coverPhotoId && !getPhoto(group, wideSpec.coverPhotoId)) {
      items.push({
        key: `wide:${group.id}:cover-missing`,
        profileId: 'wide',
        groupId: group.id,
        status: 'review',
        kind: 'cover-missing',
        title: `宽屏 ·《${group.title}》指定封面已撤除`,
        detail: `宽屏为该组指定的封面照片已从公共组撤掉, 封面大色块会回退到第一张, 但原有特殊摆法需要人工确认。`,
      });
    } else {
      const lockNote = group.lockedCoverPhotoId
        ? '锁定封面在位, 宽屏固定首位与阻挡吸附规则继续生效。'
        : `宽屏摆法(${wideModeLabel(wideSpec.mode)}: 封面 ${wideSpec.coverSpan} 列 / 小图 ${wideSpec.thumbSpan} 列)按角色排版, 公共组新增或撤掉小图后会按浏览顺序自动回流。`;
      items.push({
        key: `wide:${group.id}:inherit`,
        profileId: 'wide',
        groupId: group.id,
        status: 'inherit',
        kind: 'layout',
        title: `宽屏 ·《${group.title}》可继承`,
        detail: lockNote,
      });
    }

    // ---- 窄屏 ----
    const narrowSpec = state.narrow.specs[group.id] ?? defaultNarrowSpec();
    items.push({
      key: `narrow:${group.id}:inherit`,
      profileId: 'narrow',
      groupId: group.id,
      status: 'inherit',
      kind: 'layout',
      title: `窄屏 ·《${group.title}》可继承`,
      detail: `窄屏采用「${narrowLayoutLabel(narrowSpec.layout)}」, 只依赖组内浏览顺序, 不绑定单张照片坐标; 公共组增删图片后自动按序重排, 无需核对。`,
    });
  }

  return items
    .filter((it) => it.status === 'review' || true)
    .sort((a, b) => (a.status === b.status ? a.key.localeCompare(b.key) : a.status === 'review' ? -1 : 1));
}

export function auditSummary(items: AuditItem[]): { inherit: number; review: number } {
  return {
    inherit: items.filter((i) => i.status === 'inherit').length,
    review: items.filter((i) => i.status === 'review').length,
  };
}

export function wideModeLabel(mode: WideSpec['mode']): string {
  return mode === 'hero' ? '通栏封面' : mode === 'thumb-grid' ? '全小图组' : '封面+小图组';
}

export function narrowLayoutLabel(layout: NarrowSpec['layout']): string {
  return layout === 'grid2' ? '双列小图' : layout === 'grid3' ? '三列小图' : '顺序纵排';
}

// ---------------------------------------------------------------------------
// 导出 / 导入
// ---------------------------------------------------------------------------

export function buildExport(state: ExhibitionState): string {
  return JSON.stringify(
    {
      app: 'photo-layout-console',
      kind: 'layout-export',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      state,
    },
    null,
    2,
  );
}

export type ImportResult = { ok: true; state: ExhibitionState } | { ok: false; error: string };

function fail(error: string): ImportResult {
  return { ok: false, error };
}

/** 读取并校验布局 JSON; 接受本工具导出的外壳, 也接受裸 state */
export function parseImport(text: string): ImportResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return fail(`JSON 语法错误: ${(e as Error).message}`);
  }
  const candidate = (data as { state?: unknown })?.state ?? data;
  try {
    return { ok: true, state: normalizeState(candidate) };
  } catch (e) {
    return fail((e as Error).message);
  }
}

function asString(v: unknown, fallback: string): string {
  return typeof v === 'string' && v.length > 0 ? v : fallback;
}

function normalizeState(raw: unknown): ExhibitionState {
  if (!raw || typeof raw !== 'object') throw new Error('文件中没有布局数据对象');
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.groups)) throw new Error('缺少 groups(照片组)数组');

  const groups: Group[] = r.groups.map((gRaw, gi) => {
    const g = gRaw as Record<string, unknown> | null;
    if (!g || typeof g.id !== 'string') throw new Error(`第 ${gi + 1} 个组缺少 id`);
    if (!Array.isArray(g.photos)) throw new Error(`组《${g.id}》缺少 photos 数组`);
    const photos: Photo[] = g.photos.map((pRaw, pi) => {
      const p = pRaw as Record<string, unknown> | null;
      return {
        id: asString(p?.id, `${g.id}-photo-${pi + 1}`),
        no: typeof p?.no === 'number' && Number.isFinite(p.no) ? p.no : pi + 1,
        title: asString(p?.title, asString(g.title, '未命名')),
        color: asString(p?.color, '#8a8f98'),
      };
    });
    return {
      id: g.id,
      title: asString(g.title, g.id),
      photos,
      lockedCoverPhotoId: typeof g.lockedCoverPhotoId === 'string' ? g.lockedCoverPhotoId : undefined,
      blurb: typeof g.blurb === 'string' ? g.blurb : undefined,
    };
  });

  const idSet = new Set(groups.map((g) => g.id));
  const filterIds = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && idSet.has(x)) : [];

  const commonOrder = filterIds(r.commonOrder);
  for (const g of groups) if (!commonOrder.includes(g.id)) commonOrder.push(g.id);
  if (commonOrder.length === 0) throw new Error('共同顺序为空');

  const normProfile = (
    pid: ProfileId,
    pRaw: unknown,
    buildSpec: (g: Group) => WideSpec | NarrowSpec,
  ): ExhibitionState['wide'] | ExhibitionState['narrow'] => {
    const p = (pRaw ?? {}) as Record<string, unknown>;
    const order = filterIds(p.order);
    for (const g of groups) if (!order.includes(g.id)) order.push(g.id);
    const specs: Record<string, WideSpec | NarrowSpec> = {};
    const rawSpecs = (p.specs ?? {}) as Record<string, unknown>;
    for (const g of groups) {
      const base = buildSpec(g);
      const saved = (rawSpecs[g.id] ?? {}) as Record<string, unknown>;
      if (pid === 'wide') {
        const b = base as WideSpec;
        specs[g.id] = {
          mode: ['cover-strip', 'thumb-grid', 'hero'].includes(saved.mode as string)
            ? (saved.mode as WideSpec['mode'])
            : b.mode,
          coverPhotoId: typeof saved.coverPhotoId === 'string' ? saved.coverPhotoId : b.coverPhotoId,
          coverSpan:
            typeof saved.coverSpan === 'number' ? clamp(Math.round(saved.coverSpan), 2, 12) : b.coverSpan,
          thumbSpan:
            typeof saved.thumbSpan === 'number' ? clamp(Math.round(saved.thumbSpan), 1, 6) : b.thumbSpan,
        } satisfies WideSpec;
      } else {
        const b = base as NarrowSpec;
        specs[g.id] = {
          layout: ['stack', 'grid2', 'grid3'].includes(saved.layout as string)
            ? (saved.layout as NarrowSpec['layout'])
            : b.layout,
        } satisfies NarrowSpec;
      }
    }
    return {
      id: pid,
      name: pid === 'wide' ? '宽屏版面' : '窄屏版面',
      order,
      orderCustomized: Boolean(p.orderCustomized) && !sameOrder(order, commonOrder),
      specs: specs as Record<string, WideSpec>,
    };
  };

  const wide = normProfile('wide', r.wide, (g) => defaultWideSpec(g)) as ExhibitionState['wide'];
  const narrow = normProfile('narrow', r.narrow, () => defaultNarrowSpec()) as ExhibitionState['narrow'];

  return {
    app: 'photo-layout-console',
    schemaVersion: 1,
    exhibitionTitle: asString(r.exhibitionTitle, '未命名摄影展'),
    groups,
    commonOrder,
    wide,
    narrow,
  };
}

export function downloadLayoutJson(state: ExhibitionState): void {
  const blob = new Blob([buildExport(state)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  a.href = url;
  a.download = `photo-layout-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
