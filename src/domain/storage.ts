/**
 * 本地保存（localStorage）。只保存演出版正式清单；
 * 试算草稿 / 批量会话是临时态，不落盘。
 */
import type { LightGroup } from '../types'
import { STORAGE_KEY } from '../data/seed'

export interface StoredPatch {
  app: 'stage-patch-planner'
  version: 1
  savedAt: string
  groups: LightGroup[]
}

export function saveShowToLocal(groups: readonly LightGroup[]): { ok: true; savedAt: string } | { ok: false; error: string } {
  try {
    const savedAt = new Date().toISOString()
    const payload: StoredPatch = {
      app: 'stage-patch-planner',
      version: 1,
      savedAt,
      groups: groups.map((g) => ({ ...g })),
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    return { ok: true, savedAt }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 读取并做最基本的形状校验；不合法 / 不存在都返回 null（回退内置示例） */
export function loadShowFromLocal(): StoredPatch | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as Partial<StoredPatch>
    if (data?.app !== 'stage-patch-planner' || data.version !== 1 || !Array.isArray(data.groups)) {
      return null
    }
    const valid = data.groups.every(
      (g) =>
        g &&
        typeof g.id === 'string' &&
        typeof g.name === 'string' &&
        typeof g.zoneId === 'string' &&
        Number.isInteger(g.start) &&
        typeof g.specId === 'string' &&
        typeof g.locked === 'boolean',
    )
    if (!valid) return null
    return data as StoredPatch
  } catch {
    return null
  }
}

export function clearLocalShow(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* 隐私模式等场景忽略 */
  }
}
