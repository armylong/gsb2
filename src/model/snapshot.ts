import type { AnalysisResult, TimetableData, TimetableSnapshot } from './types'
import { analyzeTimetable } from './analysis'

const STORAGE_KEY = 'model-rail-snapshots-v1'

export function makeSnapshot(name: string, data: TimetableData): TimetableSnapshot {
  return {
    id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    createdAt: Date.now(),
    data: structuredClone(data),
    analysis: analyzeTimetable(data),
  }
}

export function loadSnapshots(): TimetableSnapshot[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as TimetableSnapshot[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function persistSnapshots(list: TimetableSnapshot[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    // 存储不可用时静默降级，内存里仍可对比
  }
}

export type ConflictKey = string

export function conflictKey(
  kind: string,
  locationId: string,
  a: string,
  b: string,
  startMin: number,
): ConflictKey {
  return `${kind}|${locationId}|${[a, b].sort().join('~')}|${Math.round(startMin)}`
}

export interface DiffResult {
  added: AnalysisResult['conflicts']
  removed: AnalysisResult['conflicts']
  kept: AnalysisResult['conflicts']
  turnAdded: AnalysisResult['turnWarnings']
  turnRemoved: AnalysisResult['turnWarnings']
}

/** 对比当前图与某个快照：哪些冲突新增、哪些消失 */
export function diffAnalysis(current: AnalysisResult, base: AnalysisResult): DiffResult {
  const keyOf = (c: AnalysisResult['conflicts'][number]) =>
    conflictKey(c.kind, c.locationId, c.trainA, c.trainB, c.startMin)
  const baseMap = new Map(base.conflicts.map((c) => [keyOf(c), c]))
  const curMap = new Map(current.conflicts.map((c) => [keyOf(c), c]))
  const added = current.conflicts.filter((c) => !baseMap.has(keyOf(c)))
  const removed = base.conflicts.filter((c) => !curMap.has(keyOf(c)))
  const kept = current.conflicts.filter((c) => baseMap.has(keyOf(c)))

  const twKey = (w: AnalysisResult['turnWarnings'][number]) =>
    `turn|${w.equipment}|${w.firstTrain}|${w.secondTrain}`
  const baseTurn = new Set(base.turnWarnings.map(twKey))
  const curTurn = new Set(current.turnWarnings.map(twKey))
  return {
    added,
    removed,
    kept,
    turnAdded: current.turnWarnings.filter((w) => !baseTurn.has(twKey(w))),
    turnRemoved: base.turnWarnings.filter((w) => !curTurn.has(twKey(w))),
  }
}
