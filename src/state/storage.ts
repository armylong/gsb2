import type { AppData } from './types'
import { STORAGE_KEY } from './types'
import { defaultData } from './defaults'

export function loadData(): { data: AppData; source: 'storage' | 'default' } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { data: defaultData(), source: 'default' }
    const parsed = JSON.parse(raw) as AppData
    if (parsed.version !== 1 || !Array.isArray(parsed.rules) || !Array.isArray(parsed.labels)) {
      return { data: defaultData(), source: 'default' }
    }
    return {
      data: {
        version: 1,
        rules: parsed.rules,
        labels: parsed.labels,
        history: Array.isArray(parsed.history) ? parsed.history : [],
      },
      source: 'storage',
    }
  } catch {
    return { data: defaultData(), source: 'default' }
  }
}

export function saveData(data: AppData): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
  } catch {
    // 存储空间不足或隐私模式：静默失败，界面另有“已保存”状态提示
  }
}

export function clearData(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // ignore
  }
}
