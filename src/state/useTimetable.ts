import { useCallback, useMemo, useRef, useState } from 'react'
import type { TimetableData, TrackChoice } from '../model/types'
import { analyzeTimetable } from '../model/analysis'
import { changeDwell, setTrack, shiftTrain } from '../model/edit'
import {
  diffAnalysis,
  loadSnapshots,
  makeSnapshot,
  persistSnapshots,
  type DiffResult,
} from '../model/snapshot'
import type { TimetableSnapshot } from '../model/types'

const HISTORY_LIMIT = 50

export interface ApplyOutcome {
  error: string | null
}

export function useTimetable(initial: TimetableData) {
  const [data, setData] = useState<TimetableData>(() => structuredClone(initial))
  const [past, setPast] = useState<TimetableData[]>([])
  const [snapshots, setSnapshots] = useState<TimetableSnapshot[]>(() => loadSnapshots())
  const [compareId, setCompareId] = useState<string | null>(null)
  const [lastError, setLastError] = useState<string | null>(null)
  // 拖拽事务：一次 pointerdown→pointerup 只产生一条撤销记录
  const inTransaction = useRef(false)

  const analysis = useMemo(() => analyzeTimetable(data), [data])

  const pushHistory = useCallback((before: TimetableData) => {
    setPast((p) => [...p.slice(-(HISTORY_LIMIT - 1)), structuredClone(before)])
  }, [])

  const beginTransaction = useCallback(() => {
    setPast((p) => [...p.slice(-(HISTORY_LIMIT - 1)), structuredClone(data)])
    inTransaction.current = true
  }, [data])

  const endTransaction = useCallback(() => {
    inTransaction.current = false
  }, [])

  const apply = useCallback(
    (result: { ok: true; data: TimetableData } | { ok: false; error: string }): ApplyOutcome => {
      if (!result.ok) {
        setLastError(result.error)
        return { error: result.error }
      }
      if (!inTransaction.current) pushHistory(data)
      setData(result.data)
      setLastError(null)
      return { error: null }
    },
    [data, pushHistory],
  )

  const undo = useCallback(() => {
    inTransaction.current = false
    setPast((p) => {
      if (p.length === 0) return p
      const prev = p[p.length - 1]
      setData(prev)
      setLastError(null)
      return p.slice(0, -1)
    })
  }, [])

  const editDwell = useCallback(
    (trainId: string, stationIndex: number, dwell: number, scope: 'station' | 'cascade') =>
      apply(changeDwell(data, trainId, stationIndex, dwell, scope)),
    [apply, data],
  )

  const editTrack = useCallback(
    (trainId: string, stationIndex: number, track: TrackChoice | null) =>
      apply(setTrack(data, trainId, stationIndex, track)),
    [apply, data],
  )

  const nudgeTrain = useCallback(
    (trainId: string, deltaMin: number) => apply(shiftTrain(data, trainId, deltaMin)),
    [apply, data],
  )

  const resetTo = useCallback((fresh: TimetableData) => {
    inTransaction.current = false
    setData(structuredClone(fresh))
    setPast([])
    setLastError(null)
  }, [])

  const saveSnapshot = useCallback(
    (name: string) => {
      const snap = makeSnapshot(name, data)
      setSnapshots((list) => {
        const next = [...list, snap]
        persistSnapshots(next)
        return next
      })
      setCompareId(snap.id)
      return snap
    },
    [data],
  )

  const deleteSnapshot = useCallback((id: string) => {
    setSnapshots((list) => {
      const next = list.filter((s) => s.id !== id)
      persistSnapshots(next)
      return next
    })
    setCompareId((cur) => (cur === id ? null : cur))
  }, [])

  const compareSnapshot = useCallback((id: string | null) => setCompareId(id), [])

  const diff: DiffResult | null = useMemo(() => {
    if (!compareId) return null
    const base = snapshots.find((s) => s.id === compareId)
    if (!base) return null
    return diffAnalysis(analysis, base.analysis)
  }, [analysis, compareId, snapshots])

  return {
    data,
    analysis,
    past,
    canUndo: past.length > 0,
    undo,
    editDwell,
    editTrack,
    nudgeTrain,
    beginTransaction,
    endTransaction,
    resetTo,
    lastError,
    snapshots,
    saveSnapshot,
    deleteSnapshot,
    compareId,
    compareSnapshot,
    diff,
  }
}
