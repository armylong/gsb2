/** localStorage 草稿读写 */
import type { PersistedState } from './types'

const STORAGE_KEY = 'drama-pronunciation-studio:draft:v1'

export function loadPersisted(): PersistedState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as Partial<PersistedState>
    if (data.version !== 1 || !Array.isArray(data.docs) || data.docs.length === 0) return null
    return data as PersistedState
  } catch {
    return null
  }
}

export function persist(state: PersistedState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // 配额满或隐私模式下静默失败，不影响编辑
  }
}

export function clearPersisted(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
}

export const STORAGE_KEY_NAME = STORAGE_KEY
