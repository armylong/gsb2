import { reactive } from 'vue'
import type {
  GapFilters,
  GapSegment,
  GapSource,
  FixPreview,
  FlowerGroup,
  SavedTrial,
  SelectedGapRef,
  ViewMode,
} from './types'
import { SAMPLES, getSample } from './samples'
import {
  applyShift,
  defaultPreviewForGap,
  effectiveGroups,
  type DraftPlan,
} from './analysis'
import { isoFromOrd, ordFromISO } from './date'

const SAVE_KEY = 'flowerbed-gap-planner:v1'

/** 数据全是 JSON 可序列化的纯数据；用 JSON 克隆避免对 Vue 响应式代理 structuredClone 抛错 */
function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export interface AppState {
  sampleId: string
  draft: DraftPlan
  mode: ViewMode
  gapSource: GapSource
  /** 俯视格子日期游标（日序） */
  cursorOrd: number
  selectedCell: number | null
  selectedGroupId: string | null
  selectedGap: SelectedGapRef | null
  preview: FixPreview | null
  filters: GapFilters
  savedAt: string | null
  hasSave: boolean
  toast: string
}

function cloneDraft(sampleId: string): DraftPlan {
  const s = getSample(sampleId)
  return {
    groups: deepClone(s.groups) as FlowerGroup[],
    reserved: [...s.reserved],
    offsets: { ...s.offsets },
  }
}

function defaultFilters(sampleId: string): GapFilters {
  const s = getSample(sampleId)
  return {
    cell: 'all',
    from: s.season.start,
    to: s.season.end,
    kinds: ['bridge', 'reserved', 'head', 'tail', 'unplanted'],
    minDays: 1,
  }
}

function readSave(): SavedTrial | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as SavedTrial
    if (parsed.version === 1 && parsed.draft && Array.isArray(parsed.draft.groups) && parsed.draft.groups.length > 0) {
      return parsed
    }
  } catch {
    /* 存档损坏时忽略 */
  }
  return null
}

const initialSave = typeof localStorage !== 'undefined' ? readSave() : null

export const state = reactive<AppState>({
  sampleId: initialSave && SAMPLES.some((s) => s.id === initialSave.sampleId) ? initialSave.sampleId : SAMPLES[0].id,
  draft: initialSave ? initialSave.draft : cloneDraft(SAMPLES[0].id),
  mode: 'plan',
  gapSource: 'plan',
  cursorOrd: ordFromISO('2027-05-15'),
  selectedCell: null,
  selectedGroupId: null,
  selectedGap: null,
  preview: null,
  filters: defaultFilters(SAMPLES[0].id),
  savedAt: initialSave?.savedAt ?? null,
  hasSave: !!initialSave,
  toast: '',
})

if (initialSave) {
  state.filters = defaultFilters(state.sampleId)
}

let toastTimer: ReturnType<typeof setTimeout> | null = null

export function notify(message: string): void {
  state.toast = message
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    state.toast = ''
  }, 2800)
}

export const act = {
  currentSample() {
    return getSample(state.sampleId)
  },

  setMode(mode: ViewMode): void {
    state.mode = mode
  },

  setGapSource(source: GapSource): void {
    state.gapSource = source
  },

  setCursor(ord: number): void {
    const s = act.currentSample().season
    const lo = ordFromISO(s.start)
    const hi = ordFromISO(s.end)
    state.cursorOrd = Math.min(hi, Math.max(lo, ord))
  },

  toggleCellSelect(cell: number): void {
    state.selectedCell = state.selectedCell === cell ? null : cell
  },

  selectCell(cell: number | null): void {
    state.selectedCell = cell
  },

  selectGroup(id: string | null): void {
    state.selectedGroupId = id
  },

  selectGap(gap: GapSegment, source: GapSource): void {
    state.selectedGap = { source, cell: gap.cell, startOrd: gap.startOrd, endOrd: gap.endOrd }
    state.gapSource = source
    state.preview = defaultPreviewForGap(gap, source)
  },

  clearGapSelection(): void {
    state.selectedGap = null
    state.preview = null
  },

  setPreview(preview: FixPreview | null): void {
    state.preview = preview
  },

  setPreviewDelta(delta: number): void {
    if (state.preview) state.preview = { ...state.preview, delta }
  },

  /** 把预览平移量正式写入草案的开始日（模拟源下同样等价于改草案） */
  applyPreview(): void {
    const p = state.preview
    if (!p) return
    const g = state.draft.groups.find((x) => x.id === p.groupId)
    if (!g) {
      state.preview = null
      return
    }
    const newStart = isoFromOrd(ordFromISO(g.start) + p.delta)
    g.start = newStart
    const name = g.name
    const delta = p.delta
    state.preview = null
    state.selectedGap = null
    notify(`已应用：「${name}」开始日平移 ${delta > 0 ? `+${delta}` : delta} 天`)
  },

  cancelPreview(): void {
    state.preview = null
  },

  updateGroup(id: string, patch: Partial<FlowerGroup>): void {
    const g = state.draft.groups.find((x) => x.id === id)
    if (!g) return
    Object.assign(g, patch)
    const n = act.currentSample().cellCount
    if (Number.isFinite(g.cellStart)) g.cellStart = Math.max(0, Math.min(n - 1, Math.round(g.cellStart)))
    if (Number.isFinite(g.cover)) g.cover = Math.max(1, Math.min(n, Math.round(g.cover)))
    g.cover = Math.min(g.cover, n - g.cellStart)
    if (Number.isFinite(g.duration)) g.duration = Math.max(1, Math.min(200, Math.round(g.duration)))
    if (g.start && !/^\d{4}-\d{2}-\d{2}$/.test(g.start)) g.start = act.currentSample().season.start
  },

  addGroup(): void {
    const s = act.currentSample()
    const palette = ['#4f9d69', '#2a78d6', '#eb6834', '#6250d6', '#008300', '#e34948']
    const id = `g-${Date.now().toString(36)}`
    const g: FlowerGroup = {
      id,
      name: `新花组 ${state.draft.groups.length + 1}`,
      variety: '菊花',
      color: palette[state.draft.groups.length % palette.length],
      start: s.season.start,
      duration: 20,
      cellStart: 0,
      cover: 2,
      fixed: false,
    }
    state.draft.groups.push(g)
    state.selectedGroupId = id
    notify('已添加一个花组，可在右侧编辑日期、天数与覆盖格数')
  },

  removeGroup(id: string): void {
    const idx = state.draft.groups.findIndex((g) => g.id === id)
    if (idx < 0) return
    const [removed] = state.draft.groups.splice(idx, 1)
    if (state.selectedGroupId === id) state.selectedGroupId = null
    if (state.preview?.groupId === id) state.preview = null
    notify(`已删除「${removed.name}」`)
  },

  setOffset(variety: string, days: number): void {
    state.draft.offsets[variety] = Math.max(-14, Math.min(45, Math.round(days) || 0))
  },

  toggleReserved(cell: number): void {
    const idx = state.draft.reserved.indexOf(cell)
    if (idx >= 0) {
      state.draft.reserved.splice(idx, 1)
    } else {
      if (state.draft.reserved.length >= 2) {
        notify('最多保留两格固定留白')
        return
      }
      state.draft.reserved.push(cell)
      state.draft.reserved.sort((a, b) => a - b)
    }
  },

  patchFilters(patch: Partial<GapFilters>): void {
    Object.assign(state.filters, patch)
  },

  resetFilters(): void {
    state.filters = defaultFilters(state.sampleId)
  },

  loadSample(id: string): void {
    const s = getSample(id)
    state.sampleId = s.id
    state.draft = cloneDraft(s.id)
    state.mode = 'plan'
    state.gapSource = 'plan'
    state.cursorOrd = ordFromISO('2027-05-15')
    state.selectedCell = null
    state.selectedGroupId = null
    state.selectedGap = null
    state.preview = null
    state.filters = defaultFilters(s.id)
    notify(`已载入「${s.name}」，这是一套可走完一季的样例`)
  },

  /** 需求 6：回到当前样例的原计划（丢弃所有试法修改） */
  resetToOriginal(): void {
    const s = act.currentSample()
    state.draft = cloneDraft(s.id)
    state.selectedGap = null
    state.preview = null
    state.filters = defaultFilters(s.id)
    notify('已回到样例原计划')
  },

  saveTrial(): void {
    const payload: SavedTrial = {
      version: 1,
      sampleId: state.sampleId,
      savedAt: new Date().toISOString(),
      draft: deepClone(state.draft) as SavedTrial['draft'],
    }
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(payload))
      state.savedAt = payload.savedAt
      state.hasSave = true
      notify('当前试法已保存到本机浏览器，刷新后仍可恢复')
    } catch {
      notify('保存失败：浏览器本地存储不可用')
    }
  },

  restoreTrial(): void {
    const saved = readSave()
    if (!saved) {
      notify('还没有保存过试法')
      return
    }
    if (SAMPLES.some((s) => s.id === saved.sampleId)) state.sampleId = saved.sampleId
    state.draft = saved.draft
    state.selectedGap = null
    state.preview = null
    state.filters = defaultFilters(state.sampleId)
    state.savedAt = saved.savedAt
    state.hasSave = true
    notify('已恢复上次保存的试法')
  },

  savedTimeLabel(): string {
    if (!state.savedAt) return ''
    try {
      return new Date(state.savedAt).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    } catch {
      return ''
    }
  },

  isDirty(): boolean {
    const original = cloneDraft(state.sampleId)
    return JSON.stringify(state.draft) !== JSON.stringify(original)
  },
}

/** 当前视图实际用于绘制的有效花组（含调期预览覆盖） */
export function displayEff(source: GapSource) {
  return applyShift(effectiveGroups(state.draft, source), state.preview, source)
}
