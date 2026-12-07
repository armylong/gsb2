import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  DisplayMode, Id, Operation, Snapshot, TransformDoc, Vertex, ViewState,
} from './types'
import type { Point } from '../math/geometry'
import { evaluate, newId, reorderOperations } from './engine'
import { createVertex, defaultDoc, makeOperation } from './factory'
import {
  loadDoc, loadMode, loadSnapshots, loadStep, loadView, saveDoc,
  saveMode, saveSnapshots, saveStep, saveView,
} from './storage'

export interface Flash {
  /** 受影响的操作 id；null 表示结构性变化（增删、重排） */
  opIds: Id[] | null
  nonce: number
  reason: string
}

export const useLabStore = () => {
  const [doc, setDoc] = useState<TransformDoc>(() => loadDoc() ?? defaultDoc())
  const [snapshots, setSnapshots] = useState<Snapshot[]>(() => loadSnapshots())
  const [view, setView] = useState<ViewState>(() => loadView() ?? { scale: 40, centerX: 0, centerY: 0 })
  const [mode, setMode] = useState<DisplayMode>(() => (loadMode() as DisplayMode) ?? 'exact')
  const [flash, setFlash] = useState<Flash | null>(null)
  const flashTimer = useRef<number | null>(null)

  const evalResult = useMemo(() => evaluate(doc), [doc])
  const maxStep = doc.operations.length
  const [stepIndex, setStepIndexState] = useState<number>(() => {
    const s = loadStep()
    return s === null ? maxStep : Math.min(s, maxStep)
  })

  useEffect(() => { setStepIndexState((s) => Math.min(s, maxStep)) }, [maxStep])
  useEffect(() => { saveDoc(doc) }, [doc])
  useEffect(() => { saveSnapshots(snapshots) }, [snapshots])
  useEffect(() => { saveView(view) }, [view])
  useEffect(() => { saveMode(mode) }, [mode])
  useEffect(() => { saveStep(stepIndex) }, [stepIndex])

  const setStepIndex = useCallback((s: number) => {
    setStepIndexState(Math.max(0, Math.min(maxStep, Math.round(s))))
  }, [maxStep])

  const triggerFlash = useCallback((opIds: Id[] | null, reason: string) => {
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current)
    setFlash({ opIds, nonce: Date.now(), reason })
    flashTimer.current = window.setTimeout(() => setFlash(null), 2600)
  }, [])

  // ---- 文档级 ----
  const setTitle = useCallback((title: string) => setDoc((d) => ({ ...d, title })), [])
  const replaceDoc = useCallback((next: TransformDoc) => {
    setDoc(next)
    setStepIndexState(next.operations.length)
    triggerFlash(null, '已载入新的过程')
  }, [triggerFlash])

  // ---- 顶点 ----
  const addVertexAt = useCallback((x: number, y: number) => {
    setDoc((d) => {
      const base = String.fromCharCode(65 + (d.vertices.length % 26))
      const used = new Set(d.vertices.map((v) => v.label))
      let name = base
      let k = 0
      while (used.has(name)) {
        k += 1
        name = `${base}${k}`
      }
      const vertex: Vertex = createVertex(name, x, y)
      return { ...d, vertices: [...d.vertices, vertex], traceVertexId: d.traceVertexId ?? vertex.id }
    })
  }, [])

  const moveVertexExact = useCallback((id: Id, x: number, y: number) => {
    // 拖动用整数格点；直接替换成新的精确整数坐标（不是对旧坐标做浮点叠加）
    setDoc((d) => ({
      ...d,
      vertices: d.vertices.map((v) => {
        if (v.id !== id) return v
        const p = createVertex(v.label, x, y)
        return { ...v, pos: p.pos }
      }),
    }))
  }, [])

  /** 用精确数直接替换某个初始顶点的坐标（分数输入走这里，绝不经过浮点）。 */
  const replaceVertexPos = useCallback((id: Id, pos: Point) => {
    setDoc((d) => ({
      ...d,
      vertices: d.vertices.map((v) => (v.id === id ? { ...v, pos } : v)),
    }))
  }, [])

  const removeVertex = useCallback((id: Id) => {
    setDoc((d) => ({
      ...d,
      vertices: d.vertices.filter((v) => v.id !== id),
      traceVertexId: d.traceVertexId === id ? null : d.traceVertexId,
    }))
  }, [])

  const setTraceVertex = useCallback((id: Id | null) => {
    setDoc((d) => ({ ...d, traceVertexId: id }))
  }, [])

  // ---- 操作 ----
  const addOperation = useCallback((kind: Operation['kind']) => {
    setDoc((d) => ({ ...d, operations: [...d.operations, makeOperation(kind)] }))
  }, [])

  const updateOperation = useCallback((id: Id, patch: Partial<Operation>) => {
    setDoc((d) => ({
      ...d,
      operations: d.operations.map((op) => (op.id === id ? ({ ...op, ...patch } as Operation) : op)),
    }))
  }, [])

  const removeOperation = useCallback((id: Id) => {
    setDoc((d) => ({ ...d, operations: d.operations.filter((op) => op.id !== id) }))
  }, [])

  const toggleOperation = useCallback((id: Id) => {
    setDoc((d) => ({
      ...d,
      operations: d.operations.map((op) => (op.id === id ? ({ ...op, enabled: !op.enabled } as Operation) : op)),
    }))
  }, [])

  const reorder = useCallback((from: number, to: number) => {
    setDoc((d) => reorderOperations(d, from, to))
  }, [])

  /** 参照系切换：标出从这一步开始所有被重新计算的操作（要求2）。 */
  const setOperationFrame = useCallback((index: number, frame: Operation['frame']) => {
    setDoc((d) => {
      const target = d.operations[index]
      if (!target || target.frame === frame) return d
      const affected = d.operations.slice(index).map((op) => op.id)
      triggerFlash(affected, `参照系改为「${frame === 'moving' ? '随图轴' : '纸面原轴'}」：第 ${index + 1} 步及其后全部重新计算`)
      return {
        ...d,
        operations: d.operations.map((op, i) => (i === index ? ({ ...op, frame } as Operation) : op)),
      }
    })
  }, [triggerFlash])

  // ---- 快照 ----
  const addSnapshot = useCallback((name: string) => {
    const snap: Snapshot = { id: newId(), name, createdAt: Date.now(), doc: structuredClone(doc) }
    setSnapshots((s) => [...s, snap])
  }, [doc])

  const removeSnapshot = useCallback((id: Id) => {
    setSnapshots((s) => s.filter((x) => x.id !== id))
  }, [])

  const resetAll = useCallback(() => {
    setDoc(defaultDoc())
    setStepIndexState(0)
  }, [])

  return {
    doc, evalResult, view, setView, mode, setMode, stepIndex, setStepIndex, maxStep,
    flash,
    setTitle, replaceDoc, resetAll,
    addVertexAt, moveVertexExact, replaceVertexPos, removeVertex, setTraceVertex,
    addOperation, updateOperation, removeOperation, toggleOperation, reorder, setOperationFrame,
    snapshots, addSnapshot, removeSnapshot,
  }
}

export type LabStore = ReturnType<typeof useLabStore>
