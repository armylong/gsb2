import { STORAGE_KEY } from './data'
import type { RoundRecord } from './types'

interface PersistedShape {
  version: 1
  extraRounds: RoundRecord[]
}

/** 只持久化用户本次确认加入的轮次；内置两轮始终由代码提供，避免脏数据影响基线 */
export function loadExtraRounds(): RoundRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as Partial<PersistedShape>
    if (!parsed || !Array.isArray(parsed.extraRounds)) return []
    return parsed.extraRounds.filter(
      (r): r is RoundRecord =>
        Boolean(r) && typeof r.id === 'string' && Array.isArray(r.pairs) && Array.isArray(r.reasons),
    )
  } catch {
    return []
  }
}

export function saveExtraRounds(extraRounds: RoundRecord[]): void {
  try {
    const payload: PersistedShape = { version: 1, extraRounds }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // 隐私模式或存储满时静默降级：本次会话内状态仍然可用
  }
}

export function clearPersistedRounds(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // ignore
  }
}
