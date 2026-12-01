import type { Decision, ReviewState, UndoBatch } from '../core/types'

export const STORAGE_KEY = 'term-review:state:v1'

const storageAvailable = (): boolean => {
  try {
    const key = `${STORAGE_KEY}:probe`
    window.localStorage.setItem(key, '1')
    window.localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

export interface LoadResult {
  state: ReviewState | null
  error?: string
}

function isDecision(value: unknown): value is Decision {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.id === 'string' &&
    typeof record.paragraphId === 'string' &&
    typeof record.matchedText === 'string' &&
    typeof record.start === 'number' &&
    typeof record.end === 'number' &&
    (record.action === 'keep' || record.action === 'replace') &&
    (record.status === 'pending' || record.status === 'applied' || record.status === 'kept') &&
    typeof record.anchor === 'object' &&
    record.anchor !== null
  )
}

export function loadState(): LoadResult {
  if (!storageAvailable()) {
    return { state: null, error: '当前浏览器不允许本地存储，草稿与决定只在本次会话中有效。' }
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return { state: null }
  try {
    const parsed = JSON.parse(raw) as Partial<ReviewState>
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.texts !== 'object' ||
      !Array.isArray(parsed.decisions) ||
      !Array.isArray(parsed.undo)
    ) {
      return { state: null, error: '本地草稿格式不符合预期，已忽略。' }
    }
    if (!parsed.decisions.every(isDecision)) {
      return { state: null, error: '本地草稿中的决定数据损坏，已忽略。' }
    }
    const undo = parsed.undo.filter(isUndoBatch)
    return {
      state: {
        texts: { ...parsed.texts },
        decisions: parsed.decisions,
        undo,
      },
    }
  } catch (error) {
    return { state: null, error: `无法读取本地草稿：${(error as Error).message}` }
  }
}

function isUndoBatch(value: unknown): value is UndoBatch {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.id === 'string' &&
    Array.isArray(record.paragraphIds) &&
    typeof record.beforeTexts === 'object' &&
    record.beforeTexts !== null &&
    Array.isArray(record.decisionsBefore)
  )
}

export function saveState(state: ReviewState): { ok: boolean; error?: string } {
  if (!storageAvailable()) {
    return { ok: false, error: '当前浏览器不允许本地存储。' }
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    return { ok: true }
  } catch (error) {
    const message = (error as Error).name === 'QuotaExceededError' ? '本地存储空间不足。' : (error as Error).message
    return { ok: false, error: `无法写入本地草稿：${message}` }
  }
}

export function clearState(): void {
  if (!storageAvailable()) return
  window.localStorage.removeItem(STORAGE_KEY)
}

export function newDecisionId(now: number, counter: number): string {
  return `d-${now}-${counter}`
}
