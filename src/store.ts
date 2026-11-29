import { computed, reactive, ref, shallowRef, watch } from 'vue';
import { dataset } from './data/dataset';
import type { BatchFilter, BoxRect, RemeasureOverride, SharedState, ViewRect } from './types';
import { cloneFilter, createEmptyFilters } from './lib/engine';
import { buildShareUrl, decodeShare, readShareFromLocation } from './lib/share';
import { boundsOf } from './lib/geometry';

const STORAGE_KEY = 'quadrat-revisit-state-v1';

interface PersistedState {
  batchAId: string;
  batchBId: string;
  filters: Record<string, BatchFilter>;
  selectedCellId: string | null;
}

function loadInitial(): PersistedState {
  const fallback: PersistedState = {
    batchAId: dataset.batches[0].id,
    batchBId: dataset.batches[1].id,
    filters: createEmptyFilters(dataset.batches),
    selectedCellId: null,
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as PersistedState;
      // 合并:保证新增批次也有一份空条件
      const filters = createEmptyFilters(dataset.batches);
      for (const id of Object.keys(filters)) {
        if (saved.filters[id]) filters[id] = saved.filters[id];
      }
      return { ...fallback, ...saved, filters };
    }
  } catch {
    /* 本地缓存损坏时静默回退 */
  }
  return fallback;
}

const initial = loadInitial();

const batchAId = ref(initial.batchAId);
const batchBId = ref(initial.batchBId);
const filters = reactive<Record<string, BatchFilter>>(initial.filters);
/** 当前选中的稳定小格编号,跨批次切换时尽量跟住同一小格 */
const selectedCellId = ref<string | null>(initial.selectedCellId);
/** 缩放视口(数据坐标)。框选的 box 也存数据坐标,因此缩放不改变选区实际范围 */
const views = reactive<Record<string, ViewRect>>({});
/** 拖拽框选进行中的临时矩形(数据坐标) */
const draftingBox = shallowRef<BoxRect | null>(null);
const toast = ref<string>('');

function defaultView(): ViewRect {
  const all = dataset.batches.flatMap((b) => [
    ...b.cells,
    ...Object.values(b.removed),
  ]);
  const b = boundsOf(all);
  return { x: b.x - 0.5, y: b.y - 0.5, w: b.w + 1, h: b.h + 1 };
}

function viewOf(batchId: string): ViewRect {
  if (!views[batchId]) views[batchId] = defaultView();
  return views[batchId];
}

/** 直接替换某批次视口(平移交互用) */
function setView(batchId: string, v: ViewRect): void {
  views[batchId] = v;
}

const batchA = computed(() => dataset.batches.find((b) => b.id === batchAId.value)!);
const batchB = computed(() => dataset.batches.find((b) => b.id === batchBId.value)!);

function showToast(msg: string): void {
  toast.value = msg;
  window.setTimeout(() => {
    if (toast.value === msg) toast.value = '';
  }, 2600);
}

function selectCell(cellId: string | null): void {
  selectedCellId.value = cellId;
}

function setBoxMode(batchId: string, mode: BatchFilter['boxMode']): void {
  const f = filters[batchId];
  f.boxMode = mode;
  if (mode === 'none') f.box = null;
}

function setBox(batchId: string, box: BoxRect | null): void {
  filters[batchId].box = box;
}

function toggleExcludeCell(batchId: string, cellId: string): void {
  const f = filters[batchId];
  const i = f.excludedCellIds.indexOf(cellId);
  if (i >= 0) f.excludedCellIds.splice(i, 1);
  else f.excludedCellIds.push(cellId);
}

function addRemeasure(batchId: string, r: RemeasureOverride): void {
  const f = filters[batchId];
  const i = f.remeasures.findIndex((x) => x.cellId === r.cellId);
  if (i >= 0) f.remeasures.splice(i, 1, r);
  else f.remeasures.push(r);
}

function removeRemeasure(batchId: string, cellId: string): void {
  const f = filters[batchId];
  const i = f.remeasures.findIndex((x) => x.cellId === cellId);
  if (i >= 0) f.remeasures.splice(i, 1);
}

function resetFilter(batchId: string): void {
  const empty = createEmptyFilters(dataset.batches)[batchId];
  filters[batchId] = empty;
}

function zoomView(batchId: string, factor: number, center?: { x: number; y: number }): void {
  const v = viewOf(batchId);
  const cx = center?.x ?? v.x + v.w / 2;
  const cy = center?.y ?? v.y + v.h / 2;
  const nw = v.w * factor;
  const nh = v.h * factor;
  views[batchId] = {
    x: cx - ((cx - v.x) / v.w) * nw,
    y: cy - ((cy - v.y) / v.h) * nh,
    w: nw,
    h: nh,
  };
}

function resetView(batchId: string): void {
  views[batchId] = defaultView();
}

/** 让当前视口居中到某个小格(跨批次跟住同一小格时调用) */
function centerOnCell(batchId: string, cellId: string): void {
  const batch = dataset.batches.find((b) => b.id === batchId);
  const cell = batch?.cells.find((c) => c.cellId === cellId);
  if (!cell) return;
  const v = viewOf(batchId);
  views[batchId] = {
    ...v,
    x: cell.x + cell.w / 2 - v.w / 2,
    y: cell.y + cell.h / 2 - v.h / 2,
  };
}

function currentSharedState(): SharedState {
  return {
    datasetId: dataset.id,
    datasetVersion: dataset.version,
    batchA: batchAId.value,
    batchB: batchBId.value,
    filters: JSON.parse(JSON.stringify(filters)) as Record<string, BatchFilter>,
  };
}

async function copyShareLink(): Promise<void> {
  const url = buildShareUrl(currentSharedState());
  try {
    await navigator.clipboard.writeText(url);
    showToast('分享链接已复制,同事打开即得到完全相同的对照');
  } catch {
    window.prompt('复制下面的分享链接:', url);
  }
}

/** 校验并应用一份分享状态(版本不匹配拒绝载入) */
function applySharedState(state: SharedState): boolean {
  if (state.datasetId !== dataset.id || state.datasetVersion !== dataset.version) {
    showToast('数据版本不匹配,未载入分享条件');
    return false;
  }
  batchAId.value = state.batchA;
  batchBId.value = state.batchB;
  for (const id of Object.keys(filters)) {
    filters[id] = state.filters[id] ? cloneFilter(state.filters[id]) : createEmptyFilters(dataset.batches)[id];
  }
  showToast('已载入分享的筛选条件');
  return true;
}

/** 接受分享 token 或完整分享链接,解码后应用 */
function importShareToken(input: string): boolean {
  try {
    const token = input.trim().replace(/^.*#s=/, '');
    return applySharedState(decodeShare(token));
  } catch {
    showToast('分享内容解析失败');
    return false;
  }
}

/** 启动时若 URL 带分享参数,直接还原 */
function applyShareFromUrl(): void {
  const state = readShareFromLocation();
  if (state) applySharedState(state);
}

watch(
  [batchAId, batchBId, filters, selectedCellId],
  () => {
    const persisted: PersistedState = {
      batchAId: batchAId.value,
      batchBId: batchBId.value,
      filters: JSON.parse(JSON.stringify(filters)) as Record<string, BatchFilter>,
      selectedCellId: selectedCellId.value,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
  },
  { deep: true },
);

/** 测试专用:把全部状态恢复到初始空条件 */
export function resetStoreForTest(): void {
  batchAId.value = dataset.batches[0].id;
  batchBId.value = dataset.batches[1].id;
  const empty = createEmptyFilters(dataset.batches);
  for (const id of Object.keys(filters)) delete filters[id];
  Object.assign(filters, empty);
  for (const id of Object.keys(views)) delete views[id];
  selectedCellId.value = null;
  draftingBox.value = null;
  toast.value = '';
  window.localStorage.removeItem(STORAGE_KEY);
}

export function useAppStore() {
  return {
    dataset,
    batchAId,
    batchBId,
    batchA,
    batchB,
    filters,
    selectedCellId,
    draftingBox,
    toast,
    viewOf,
    setView,
    selectCell,
    setBoxMode,
    setBox,
    toggleExcludeCell,
    addRemeasure,
    removeRemeasure,
    resetFilter,
    zoomView,
    resetView,
    centerOnCell,
    copyShareLink,
    importShareToken,
    applyShareFromUrl,
    showToast,
  };
}
