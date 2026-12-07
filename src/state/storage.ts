// localStorage 持久化与文件导入导出。
import type { Snapshot, TransformDoc } from './types'

const DOC_KEY = 'ptl.doc.v1'
const SNAP_KEY = 'ptl.snapshots.v1'
const VIEW_KEY = 'ptl.view.v1'
const MODE_KEY = 'ptl.mode.v1'
const STEP_KEY = 'ptl.step.v1'

export const loadDoc = (): TransformDoc | null => {
  try {
    const raw = localStorage.getItem(DOC_KEY)
    return raw ? (JSON.parse(raw) as TransformDoc) : null
  } catch {
    return null
  }
}

export const saveDoc = (doc: TransformDoc): void => {
  try {
    localStorage.setItem(DOC_KEY, JSON.stringify(doc))
  } catch {
    /* 隐私模式等场景下静默失败 */
  }
}

export const loadSnapshots = (): Snapshot[] => {
  try {
    const raw = localStorage.getItem(SNAP_KEY)
    return raw ? (JSON.parse(raw) as Snapshot[]) : []
  } catch {
    return []
  }
}

export const saveSnapshots = (snapshots: Snapshot[]): void => {
  try {
    localStorage.setItem(SNAP_KEY, JSON.stringify(snapshots))
  } catch {
    /* ignore */
  }
}

export interface PersistedView {
  scale: number
  centerX: number
  centerY: number
}

export const loadView = (): PersistedView | null => {
  try {
    const raw = localStorage.getItem(VIEW_KEY)
    return raw ? (JSON.parse(raw) as PersistedView) : null
  } catch {
    return null
  }
}

export const saveView = (v: PersistedView): void => {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(v))
  } catch {
    /* ignore */
  }
}

export const loadMode = (): string | null => localStorage.getItem(MODE_KEY)
export const saveMode = (m: string): void => localStorage.setItem(MODE_KEY, m)
export const loadStep = (): number | null => {
  const raw = localStorage.getItem(STEP_KEY)
  return raw === null ? null : Number(raw)
}
export const saveStep = (s: number): void => localStorage.setItem(STEP_KEY, String(s))

export const exportDoc = (doc: TransformDoc): void => {
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${doc.title.replace(/[\\/:*?"<>|]/g, '_') || '变换过程'}.ptl.json`
  a.click()
  URL.revokeObjectURL(url)
}

export const importDocText = (text: string): TransformDoc => {
  const parsed = JSON.parse(text) as TransformDoc
  if (parsed.version !== 1 || !Array.isArray(parsed.vertices) || !Array.isArray(parsed.operations)) {
    throw new Error('文件格式不正确：缺少 version / vertices / operations 字段')
  }
  return parsed
}
