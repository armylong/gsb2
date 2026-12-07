// localStorage 持久化：
//  1) 工作区自动保存（目标 + 正在试摆的积木台 + 入口/工具等），重开回到原状态
//  2) 教师自填目标的命名存档（可载入、删除）
import { N, type Heights, type Targets, type ViewKey } from './types'

const WORKSPACE_KEY = 'block-shadow-lab:workspace:v1'
const SAVES_KEY = 'block-shadow-lab:saves:v1'

export interface WorkspaceSnapshot {
  version: 1
  savedAt: number
  mode: 'build' | 'target'
  gridTool: 'probe' | 'edit'
  targets: Targets
  heights: Heights
  activePresetId: string | null
}

export interface SavedTarget {
  id: string
  name: string
  createdAt: number
  targets: Targets
  heights: Heights
}

function storageAvailable(): boolean {
  try {
    const k = '__bsl_test__'
    window.localStorage.setItem(k, '1')
    window.localStorage.removeItem(k)
    return true
  } catch {
    return false
  }
}

function isBoolGrid(v: unknown): v is boolean[][] {
  return (
    Array.isArray(v) &&
    v.length === N &&
    v.every((row) => Array.isArray(row) && row.length === N && row.every((cell) => typeof cell === 'boolean'))
  )
}

function isHeights(v: unknown): v is Heights {
  return (
    Array.isArray(v) &&
    v.length === N &&
    v.every(
      (row) =>
        Array.isArray(row) &&
        row.length === N &&
        row.every((cell) => typeof cell === 'number' && Number.isInteger(cell) && cell >= 0 && cell <= 4),
    )
  )
}

function isTargets(v: unknown): v is Targets {
  if (!v || typeof v !== 'object') return false
  const t = v as Record<ViewKey, unknown>
  return isBoolGrid(t.front) && isBoolGrid(t.side) && isBoolGrid(t.top)
}

export function loadWorkspace(): WorkspaceSnapshot | null {
  if (!storageAvailable()) return null
  try {
    const raw = window.localStorage.getItem(WORKSPACE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as Partial<WorkspaceSnapshot>
    if (data.version !== 1 || !isTargets(data.targets) || !isHeights(data.heights)) return null
    return {
      version: 1,
      savedAt: typeof data.savedAt === 'number' ? data.savedAt : Date.now(),
      mode: data.mode === 'target' ? 'target' : 'build',
      gridTool: data.gridTool === 'edit' ? 'edit' : 'probe',
      targets: data.targets,
      heights: data.heights,
      activePresetId: typeof data.activePresetId === 'string' ? data.activePresetId : null,
    }
  } catch {
    return null
  }
}

export function saveWorkspace(snap: Omit<WorkspaceSnapshot, 'version' | 'savedAt'>): number | null {
  if (!storageAvailable()) return null
  try {
    const savedAt = Date.now()
    const payload: WorkspaceSnapshot = { version: 1, savedAt, ...snap }
    window.localStorage.setItem(WORKSPACE_KEY, JSON.stringify(payload))
    return savedAt
  } catch {
    return null
  }
}

export function loadSavedTargets(): SavedTarget[] {
  if (!storageAvailable()) return []
  try {
    const raw = window.localStorage.getItem(SAVES_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr
      .filter((s): s is SavedTarget => !!s && typeof s.id === 'string' && typeof s.name === 'string' && isTargets(s.targets) && isHeights(s.heights))
      .map((s) => ({ ...s, createdAt: typeof s.createdAt === 'number' ? s.createdAt : Date.now() }))
      .sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
}

export function persistSavedTargets(saves: SavedTarget[]): boolean {
  if (!storageAvailable()) return false
  try {
    window.localStorage.setItem(SAVES_KEY, JSON.stringify(saves))
    return true
  } catch {
    return false
  }
}

export function makeSaveId(): string {
  return `save-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}
