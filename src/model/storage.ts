import { cloneConfig } from './data'
import type { Config } from './types'

const KEY = 'airflow-schematic:v1'

export interface StoredState {
  working: Config
  baseline: Config | null
  baselineLabel: string
  scenarioId: string
  stepApplied: boolean
}

export function validateConfig(raw: unknown): Config | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const outside = obj.outside as Record<string, unknown> | undefined
  const openings = obj.openings as Record<string, unknown> | undefined
  if (!outside || !openings) return null
  for (const k of ['OW', 'OE', 'OS']) {
    if (typeof outside[k] !== 'number' || !Number.isFinite(outside[k])) return null
  }
  for (const [id, value] of Object.entries(openings)) {
    if (!value || typeof value !== 'object') return null
    const s = value as Record<string, unknown>
    if (typeof s.open !== 'boolean') return null
    if (typeof s.size !== 'number') return null
    if (typeof s.fanOn !== 'boolean') return null
    if (s.fanDir !== 1 && s.fanDir !== -1) return null
    if (typeof id !== 'string') return null
  }
  return raw as Config
}

export function loadStored(): Partial<StoredState> | null {
  try {
    const text = localStorage.getItem(KEY)
    if (!text) return null
    const parsed = JSON.parse(text) as Record<string, unknown>
    const working = validateConfig(parsed.working)
    if (!working) return null
    const baseline = parsed.baseline === null ? null : validateConfig(parsed.baseline)
    return {
      working: cloneConfig(working),
      baseline: baseline ? cloneConfig(baseline) : null,
      baselineLabel: typeof parsed.baselineLabel === 'string' ? parsed.baselineLabel : '',
      scenarioId: typeof parsed.scenarioId === 'string' ? parsed.scenarioId : '',
      stepApplied: typeof parsed.stepApplied === 'boolean' ? parsed.stepApplied : false,
    }
  } catch {
    return null
  }
}

export function saveStored(state: StoredState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // 存储不可用时忽略
  }
}

export function clearStored(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // 忽略
  }
}
