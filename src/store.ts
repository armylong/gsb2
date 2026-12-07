import { computed, reactive, ref } from 'vue';
import type { CutState, Piece, PlaqueType, Rect, Rotation, Sheet } from './types';
import { classifyCut, pieceBoxSize, pieceRect, rectContainsRect, validatePiece, measureGaps } from './geometry';

let seq = 0;
export function uid(prefix = 'id'): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

interface Snapshot {
  types: PlaqueType[];
  sheets: Sheet[];
  pieces: Piece[];
  kerf: number;
}

const COLORS = ['#b4552d', '#3f6f8f', '#5e7c3a', '#8a5a9c', '#b8862b', '#6b6b6b'];

function buildPresets(): { types: PlaqueType[]; sheets: Sheet[]; pieces: Piece[] } {
  const types: PlaqueType[] = [
    {
      id: 't_door',
      name: '门券牌',
      w: 90,
      h: 55,
      grained: true,
      allowedRotations: [0, 180],
      count: 6,
      color: COLORS[0],
    },
    {
      id: 't_square',
      name: '方牌',
      w: 60,
      h: 60,
      grained: false,
      allowedRotations: [0, 90, 180, 270],
      count: 4,
      color: COLORS[1],
    },
    {
      id: 't_strip',
      name: '长条牌',
      w: 130,
      h: 36,
      grained: true,
      allowedRotations: [0, 180],
      count: 3,
      color: COLORS[2],
    },
  ];

  // 练习板 A：右上角缺角 + 中间已裁掉一块
  const sheetA: Sheet = {
    id: 's_a',
    name: '练习板 A（600×400）',
    w: 600,
    h: 400,
    holes: [
      { x: 470, y: 0, w: 130, h: 110 },
      { x: 150, y: 210, w: 200, h: 90 },
    ],
  };
  // 练习板 B：侧边缺一条 + 内部小裁块
  const sheetB: Sheet = {
    id: 's_b',
    name: '练习板 B（500×500）',
    w: 500,
    h: 500,
    holes: [
      { x: 0, y: 380, w: 160, h: 120 },
      { x: 330, y: 120, w: 110, h: 80 },
    ],
  };

  const pieces: Piece[] = [
    { id: uid('p'), typeId: 't_door', sheetId: 's_a', x: 30, y: 30, rotation: 0 },
    { id: uid('p'), typeId: 't_door', sheetId: 's_a', x: 140, y: 30, rotation: 0 },
    { id: uid('p'), typeId: 't_strip', sheetId: 's_a', x: 30, y: 120, rotation: 0 },
    { id: uid('p'), typeId: 't_square', sheetId: 's_a', x: 400, y: 180, rotation: 0 },
    { id: uid('p'), typeId: 't_square', sheetId: 's_b', x: 40, y: 40, rotation: 0 },
    { id: uid('p'), typeId: 't_door', sheetId: 's_b', x: 150, y: 40, rotation: 90 },
  ];
  // 其余数量留在料堆
  const placed = new Map<string, number>();
  for (const p of pieces) placed.set(p.typeId, (placed.get(p.typeId) ?? 0) + 1);
  for (const t of types) {
    const n = t.count - (placed.get(t.id) ?? 0);
    for (let i = 0; i < n; i++) {
      pieces.push({ id: uid('p'), typeId: t.id, sheetId: null, x: 0, y: 0, rotation: 0 });
    }
  }
  return { types, sheets: [sheetA, sheetB], pieces };
}

const preset = buildPresets();

export const types = reactive<PlaqueType[]>(preset.types);
export const sheets = reactive<Sheet[]>(preset.sheets);
export const pieces = reactive<Piece[]>(preset.pieces);
export const kerf = ref(3); // 裁条宽度（锯路/刀缝）mm
export const selectedId = ref<string | null>(null);
export const cut = ref<CutState | null>(null);
export const toast = ref<{ text: string; kind: 'error' | 'info' } | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | null = null;

export function showToast(text: string, kind: 'error' | 'info' = 'info'): void {
  toast.value = { text, kind };
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = null), 3600);
}

// ---------- 历史（reactive 数组，computed 才能感知） ----------
const history = reactive<Snapshot[]>([]);
const future = reactive<Snapshot[]>([]);
const HISTORY_MAX = 60;

// structuredClone 不能克隆 Vue reactive 代理，这里用 JSON 做纯数据深拷贝
function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function snapshot(): Snapshot {
  return {
    types: deepClone(types),
    sheets: deepClone(sheets),
    pieces: deepClone(pieces),
    kerf: kerf.value,
  };
}

// 结构化序列化用于快照比较（纯数据，无函数/代理）
function snapshotKey(s: Snapshot): string {
  return JSON.stringify({ t: s.types, sh: s.sheets, p: s.pieces, k: s.kerf });
}

function pushHistory(): void {
  const s = snapshot();
  const top = history.length ? history[history.length - 1] : null;
  // 同一逻辑动作被重复触发（如 change 事件两次）：当前状态与栈顶快照相同，替换而非叠加
  if (top && snapshotKey(top) === snapshotKey(s)) {
    history[history.length - 1] = s;
    return;
  }
  history.push(s);
  if (history.length > HISTORY_MAX) history.shift();
  future.length = 0;
}

function restore(s: Snapshot): void {
  types.splice(0, types.length, ...deepClone(s.types));
  sheets.splice(0, sheets.length, ...deepClone(s.sheets));
  pieces.splice(0, pieces.length, ...deepClone(s.pieces));
  kerf.value = s.kerf;
  selectedId.value = null;
  cut.value = null;
}

export function undo(): void {
  const s = history.pop();
  if (!s) return;
  future.push(snapshot());
  restore(s);
  showToast('已退回到上一步');
}

export function redo(): void {
  const s = future.pop();
  if (!s) return;
  history.push(snapshot());
  restore(s);
}

export const canUndo = computed(() => history.length > 0);
export const canRedo = computed(() => future.length > 0);

// ---------- 选择 ----------
export function select(id: string | null): void {
  selectedId.value = id;
}
export const selectedPiece = computed(() => pieces.find((p) => p.id === selectedId.value) ?? null);

// ---------- 料堆数量 ----------
export function placedCount(typeId: string): number {
  return pieces.filter((p) => p.typeId === typeId && p.sheetId !== null).length;
}
export function trayCount(typeId: string): number {
  return pieces.filter((p) => p.typeId === typeId && p.sheetId === null).length;
}

export function getType(id: string): PlaqueType | undefined {
  return types.find((t) => t.id === id);
}
export function getSheet(id: string | null): Sheet | undefined {
  return sheets.find((s) => s.id === id);
}

// ---------- 牌子增删改 ----------
export function addType(): void {
  pushHistory();
  types.push({
    id: uid('t'),
    name: `新牌子 ${types.length + 1}`,
    w: 70,
    h: 45,
    grained: false,
    allowedRotations: [0, 90, 180, 270],
    count: 2,
    color: COLORS[types.length % COLORS.length],
  });
}

export function removeType(id: string): void {
  pushHistory();
  const idx = types.findIndex((t) => t.id === id);
  if (idx >= 0) types.splice(idx, 1);
  for (let i = pieces.length - 1; i >= 0; i--) {
    if (pieces[i].typeId === id) pieces.splice(i, 1);
  }
  if (selectedPiece.value?.typeId === id) selectedId.value = null;
}

/** 改尺寸：保留布局，校验并标明受影响的牌 */
export function updateType(id: string, patch: Partial<PlaqueType>): void {
  const t = types.find((x) => x.id === id);
  if (!t) return;
  pushHistory();
  Object.assign(t, patch);
  if (patch.grained !== undefined || patch.allowedRotations) {
    t.allowedRotations = t.grained ? [0, 180] : [0, 90, 180, 270];
  }
  // 数量变化：补齐或回收料堆里的牌
  syncCount(t);
  refreshAffected();
}

function syncCount(t: PlaqueType): void {
  const total = pieces.filter((p) => p.typeId === t.id).length;
  if (total < t.count) {
    for (let i = total; i < t.count; i++) {
      pieces.push({ id: uid('p'), typeId: t.id, sheetId: null, x: 0, y: 0, rotation: 0 });
    }
  } else if (total > t.count) {
    let remove = total - t.count;
    for (let i = pieces.length - 1; i >= 0 && remove > 0; i--) {
      if (pieces[i].typeId === t.id && pieces[i].sheetId === null) {
        pieces.splice(i, 1);
        remove--;
      }
    }
  }
}

/** 改裁条宽度：把间隙不足的牌标为受影响 */
export function updateKerf(v: number): void {
  pushHistory();
  kerf.value = Math.max(0, v);
  refreshAffected();
}

/** 重新计算所有受影响标记 */
export function refreshAffected(): void {
  for (const p of pieces) {
    if (p.sheetId === null) {
      p.affected = false;
      p.affectedReason = undefined;
      continue;
    }
    const t = getType(p.typeId);
    const sheet = getSheet(p.sheetId);
    if (!t || !sheet) continue;
    const reasons: string[] = [];
    if (t.grained && !t.allowedRotations.includes(p.rotation)) {
      reasons.push('纹向不允许当前方向');
    }
    const issues = validatePiece(sheet, pieceRect(p, t), pieces, types, p.id);
    for (const i of issues) reasons.push(i.message);
    const gaps = measureGaps(sheet, p, pieceRect(p, t), pieces, types, kerf.value);
    for (const g of gaps) {
      if (g.gap !== null && g.gap + 1e-9 < kerf.value) {
        reasons.push(`${g.side === 'left' ? '左' : g.side === 'right' ? '右' : g.side === 'top' ? '上' : '下'}边间隙 ${Math.round(g.gap * 10) / 10}mm 小于裁条 ${kerf.value}mm`);
      }
    }
    p.affected = reasons.length > 0;
    p.affectedReason = reasons.length ? reasons.join('；') : undefined;
  }
}

export function clearAffectedFlag(pieceId: string): void {
  const p = pieces.find((x) => x.id === pieceId);
  if (p) {
    p.affected = false;
    p.affectedReason = undefined;
  }
}

export const affectedPieces = computed(() => pieces.filter((p) => p.affected));

// ---------- 放置 / 移动 ----------
export interface DropResult {
  ok: boolean;
  reason?: string;
}

/**
 * 提交一次放置/移动。失败时原位置不动（拖动期间 piece 本身未被修改）。
 */
export function commitDrop(
  pieceId: string,
  sheetId: string | null,
  x: number,
  y: number,
  rotation: Rotation,
  isNew: boolean,
): DropResult {
  const p = pieces.find((x) => x.id === pieceId);
  const t = p && getType(p.typeId);
  if (!p || !t) return { ok: false, reason: '牌子不存在' };

  if (sheetId === null) {
    // 放回料堆
    if (!isNew || p.sheetId !== null) pushHistory();
    p.sheetId = null;
    p.x = 0;
    p.y = 0;
    p.affected = false;
    p.affectedReason = undefined;
    return { ok: true };
  }
  const sheet = getSheet(sheetId);
  if (!sheet) return { ok: false, reason: '纸板不存在' };

  if (t.grained && !t.allowedRotations.includes(rotation)) {
    return { ok: false, reason: '纹向限制：该牌子只能横向放置（0°/180°）' };
  }
  const rect: Rect = { x, y, ...pieceBoxSize(t, rotation) };
  const issues = validatePiece(sheet, rect, pieces, types, isNew ? undefined : p.id);
  if (issues.length) {
    return { ok: false, reason: issues.map((i) => i.message).join('；') };
  }

  pushHistory();
  p.sheetId = sheetId;
  p.x = Math.round(x * 10) / 10;
  p.y = Math.round(y * 10) / 10;
  p.rotation = rotation;
  clearAffectedFlag(p.id);
  selectedId.value = p.id;
  return { ok: true };
}

/** 旋转（受纹向限制） */
export function rotatePiece(pieceId: string, delta: 90 | -90): void {
  const p = pieces.find((x) => x.id === pieceId);
  if (!p || p.sheetId === null) return;
  const t = getType(p.typeId);
  const sheet = getSheet(p.sheetId);
  if (!t || !sheet) return;
  const next = (((p.rotation + delta) % 360) + 360) % 360 as Rotation;
  if (t.grained && !t.allowedRotations.includes(next)) {
    showToast('纹向限制：不能转到该方向', 'error');
    return;
  }
  // 绕中心旋转，保持中心不动
  const before = pieceRect(p, t);
  const cx = before.x + before.w / 2;
  const cy = before.y + before.h / 2;
  const size = pieceBoxSize(t, next);
  const nx = cx - size.w / 2;
  const ny = cy - size.h / 2;
  const rect = { x: nx, y: ny, ...size };
  const issues = validatePiece(sheet, rect, pieces, types, p.id);
  if (issues.length) {
    showToast(`旋转失败：${issues.map((i) => i.message).join('；')}；原位置保留`, 'error');
    return;
  }
  pushHistory();
  p.rotation = next;
  p.x = Math.round(nx * 10) / 10;
  p.y = Math.round(ny * 10) / 10;
  clearAffectedFlag(p.id);
}

/** 沿边微调（方向键），step 毫米 */
export function nudgePiece(pieceId: string, dx: number, dy: number, step: number): void {
  const p = pieces.find((x) => x.id === pieceId);
  if (!p || p.sheetId === null) return;
  const t = getType(p.typeId);
  const sheet = getSheet(p.sheetId);
  if (!t || !sheet) return;
  const nx = p.x + dx * step;
  const ny = p.y + dy * step;
  const rect = { x: nx, y: ny, ...pieceBoxSize(t, p.rotation) };
  const issues = validatePiece(sheet, rect, pieces, types, p.id);
  if (issues.length) {
    showToast(`微调受阻：${issues[0].message}`, 'error');
    return;
  }
  p.x = Math.round(nx * 10) / 10;
  p.y = Math.round(ny * 10) / 10;
  clearAffectedFlag(p.id);
}

// ---------- 余料切割 ----------
export function startCut(sheetId: string): void {
  const sheet = getSheet(sheetId);
  if (!sheet) return;
  const rect: Rect = { x: 20, y: 20, w: Math.min(200, sheet.w - 40), h: Math.min(150, sheet.h - 40) };
  updateCut(sheetId, rect);
}

export function updateCut(sheetId: string, rect: Rect): void {
  const sheet = getSheet(sheetId);
  if (!sheet) return;
  const clamped: Rect = {
    x: Math.max(0, Math.min(rect.x, sheet.w - 10)),
    y: Math.max(0, Math.min(rect.y, sheet.h - 10)),
    w: Math.max(10, Math.min(rect.w, sheet.w - rect.x)),
    h: Math.max(10, Math.min(rect.h, sheet.h - rect.y)),
  };
  const { crossed, contained } = classifyCut(clamped, sheet, pieces, types);
  cut.value = { sheetId, rect: clamped, crossedPieceIds: crossed, containedPieceIds: contained };
}

export function exitCut(): void {
  cut.value = null;
}

export function confirmCut(): DropResult {
  const c = cut.value;
  if (!c) return { ok: false, reason: '没有进行中的切割' };
  const sheet = getSheet(c.sheetId);
  if (!sheet) return { ok: false, reason: '纸板不存在' };
  if (c.crossedPieceIds.length) {
    return { ok: false, reason: `刀路经过 ${c.crossedPieceIds.length} 块牌子，请先移开再切` };
  }
  // 余料不能与现有裁空区重叠（否则形状不是完整矩形）
  for (const hole of sheet.holes) {
    const r = c.rect;
    const overlap =
      r.x < hole.x + hole.w && r.x + r.w > hole.x && r.y < hole.y + hole.h && r.y + r.h > hole.y;
    if (overlap) return { ok: false, reason: '余料区域与已有缺口/裁空区相交，无法切成完整矩形' };
  }
  pushHistory();

  const newSheet: Sheet = {
    id: uid('s'),
    name: `${sheet.name} · 余料`,
    w: Math.round(c.rect.w * 10) / 10,
    h: Math.round(c.rect.h * 10) / 10,
    holes: [],
    parentId: sheet.id,
    originInParent: { x: Math.round(c.rect.x * 10) / 10, y: Math.round(c.rect.y * 10) / 10 },
    note: `从 ${sheet.name} (${Math.round(c.rect.x)}, ${Math.round(c.rect.y)}) 处切出`,
  };
  sheets.push(newSheet);

  // 父板把切走的区域记为裁空矩形
  sheet.holes.push({ ...c.rect });

  // 余料内的牌子跟着搬走，坐标换算到新板
  for (const p of pieces) {
    if (c.containedPieceIds.includes(p.id)) {
      p.sheetId = newSheet.id;
      p.x = Math.round((p.x - c.rect.x) * 10) / 10;
      p.y = Math.round((p.y - c.rect.y) * 10) / 10;
      p.affected = false;
      p.affectedReason = undefined;
    }
  }
  cut.value = null;
  showToast(`已切出余料板「${newSheet.name}」，含 ${c.containedPieceIds.length} 块牌子`);
  return { ok: true };
}

export function sheetStats(sheetId: string) {
  const list = pieces.filter((p) => p.sheetId === sheetId);
  const sheet = getSheet(sheetId)!;
  const used = list.reduce((sum, p) => {
    const t = getType(p.typeId)!;
    const r = pieceRect(p, t);
    return sum + r.w * r.h;
  }, 0);
  const holeArea = sheet.holes.reduce((s, h) => s + h.w * h.h, 0);
  return {
    count: list.length,
    used,
    usable: sheet.w * sheet.h - holeArea,
  };
}

export function resetAll(): void {
  pushHistory();
  const p = buildPresets();
  types.splice(0, types.length, ...p.types);
  sheets.splice(0, sheets.length, ...p.sheets);
  pieces.splice(0, pieces.length, ...p.pieces);
  kerf.value = 3;
  selectedId.value = null;
  cut.value = null;
}

/** 新拖开始：在料堆里插入一块占位牌，使拖动 id 与真实 piece 一致 */
export function createTrayPlaceholder(typeId: string): string {
  const id = uid('p');
  pieces.push({ id, typeId, sheetId: null, x: 0, y: 0, rotation: 0 });
  return id;
}

/** 新拖取消/失败：移除占位牌（料堆数量恢复） */
export function removePlaceholder(pieceId: string): void {
  const idx = pieces.findIndex((x) => x.id === pieceId);
  if (idx >= 0 && pieces[idx].sheetId === null) pieces.splice(idx, 1);
}

export function useStore() {
  return {
    types,
    sheets,
    pieces,
    kerf,
    selectedId,
    selectedPiece,
    cut,
    toast,
    canUndo,
    canRedo,
    affectedPieces,
    undo,
    redo,
    select,
    placedCount,
    trayCount,
    getType,
    getSheet,
    addType,
    removeType,
    updateType,
    updateKerf,
    refreshAffected,
    clearAffectedFlag,
    commitDrop,
    rotatePiece,
    nudgePiece,
    startCut,
    updateCut,
    exitCut,
    confirmCut,
    sheetStats,
    resetAll,
    showToast,
  };
}
