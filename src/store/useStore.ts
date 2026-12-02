import { computed, reactive, watch } from 'vue'
import { buildSampleDataset } from '../domain/sample'
import {
  boxesForInterval,
  coveredLength,
  placedCells,
  revalidateMarker,
  segmentIdsForInterval,
  strictOverlap,
  type Interval,
} from '../domain/geometry'
import { buildLookup, type LookupResult } from '../domain/lookup'
import type {
  CoreBox,
  CoreMarker,
  Correction,
  CoreRun,
  CoreSegment,
  PersistState,
} from '../domain/types'

const STORAGE_KEY = 'core-box-locator:v1'
const VERSION = 1

interface StoreState {
  runs: CoreRun[]
  segments: CoreSegment[]
  boxes: CoreBox[]
  markers: CoreMarker[]
  corrections: Correction[]
  lastQuery: { from: number; to: number } | null
  selectedSegmentId: string | null
  selectedBoxId: string | null
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function load(): StoreState {
  const sample = buildSampleDataset()
  const fallback: StoreState = {
    ...sample,
    markers: [],
    corrections: [],
    lastQuery: null,
    selectedSegmentId: null,
    selectedBoxId: null,
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as PersistState
    if (parsed.version !== VERSION) return fallback
    return {
      runs: parsed.runs,
      segments: parsed.segments,
      boxes: parsed.boxes,
      // 旧版本标记没有 segSnapshot：按当前数据补算一次，再统一重算状态
      markers: parsed.markers.map((m) =>
        m.segSnapshot && typeof m.coverageSnapshot === 'number'
          ? m
          : {
              ...m,
              segSnapshot: segmentIdsForInterval(
                { from: m.from, to: m.kind === 'locator' ? m.from : m.to },
                parsed.segments,
              ),
              coverageSnapshot: coveredLength(
                { from: m.from, to: m.kind === 'locator' ? m.from : m.to },
                parsed.segments,
              ),
            },
      ),
      corrections: parsed.corrections,
      lastQuery: parsed.lastQuery,
      selectedSegmentId: null,
      selectedBoxId: null,
    }
  } catch {
    return fallback
  }
}

const state = reactive<StoreState>(load())

// 持久化：任何更正/标记/查询变化都会写回，刷新后保留最近一次状态
watch(
  () =>
    JSON.stringify({
      runs: state.runs,
      segments: state.segments,
      boxes: state.boxes,
      markers: state.markers,
      corrections: state.corrections,
      lastQuery: state.lastQuery,
    }),
  (json) => {
    try {
      const payload: PersistState = {
        version: VERSION,
        ...(JSON.parse(json) as Omit<PersistState, 'version'>),
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    } catch {
      /* 存储不可用时静默降级为内存态 */
    }
  },
)

let idSeq = 0
const nextId = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${(idSeq++).toString(36)}`

export interface PendingCorrection {
  description: string
  apply: () => void
}

export function useStore() {
  const depthExtent = computed<Interval>(() => {
    const all = state.runs.flatMap((r) => [r.from, r.to])
    return { from: Math.min(...all), to: Math.max(...all) }
  })

  const segmentById = (id: string | null) =>
    state.segments.find((s) => s.id === id) ?? null

  const runById = (id: string) => state.runs.find((r) => r.id === id)
  const boxById = (id: string) => state.boxes.find((b) => b.id === id)

  const boxCells = (box: CoreBox) => placedCells(box, state.segments)

  /** 与某实物段严格重叠（相接不算）的其他段，即替代样本 */
  const alternativesOf = (seg: CoreSegment) =>
    state.segments.filter((o) => o.id !== seg.id && strictOverlap(o, seg))

  const selectSegment = (id: string | null) => {
    state.selectedSegmentId = id
    const seg = segmentById(id)
    state.selectedBoxId = seg?.boxId ?? state.selectedBoxId
  }

  const selectBox = (id: string | null) => {
    state.selectedBoxId = id
  }

  // ---------- 标记 ----------
  function addMarker(kind: CoreMarker['kind'], label: string, iv: Interval): CoreMarker {
    const marker: CoreMarker = {
      id: nextId('M'),
      kind,
      label: label || (kind === 'locator' ? `定位 ${iv.from.toFixed(2)} m` : `跨箱 ${iv.from.toFixed(2)}–${iv.to.toFixed(2)} m`),
      from: iv.from,
      to: kind === 'locator' ? iv.from : iv.to,
      boxSnapshot: boxesForInterval(iv, state.segments, state.boxes),
      segSnapshot: segmentIdsForInterval(iv, state.segments),
      coverageSnapshot: coveredLength(iv, state.segments),
      status: 'ok',
      createdAt: Date.now(),
    }
    state.markers.push(
      revalidateMarker(marker, state.segments, state.runs, state.boxes),
    )
    return marker
  }

  function removeMarker(id: string) {
    const i = state.markers.findIndex((m) => m.id === id)
    if (i >= 0) state.markers.splice(i, 1)
  }

  // ---------- 更正（先预览失效标记，再应用） ----------
  /** 更正某段上下端深度 */
  function previewSegmentDepth(
    segId: string,
    next: { from: number; to: number },
  ): { ok: boolean; error?: string; affected: CoreMarker[]; pending: PendingCorrection } {
    const seg = segmentById(segId)
    if (!seg) return { ok: false, error: '找不到该段', affected: [], pending: null as never }
    if (!(next.to > next.from)) {
      return { ok: false, error: '深端必须大于浅端', affected: [], pending: null as never }
    }
    const working = clone(state)
    const target = working.segments.find((s) => s.id === segId)!
    target.from = next.from
    target.to = next.to
    const affected = state.markers
      .map((m) => revalidateMarker(m, working.segments, working.runs, working.boxes))
      .filter((m) => m.status !== 'ok')

    const pending: PendingCorrection = {
      description: `段 ${segId} 深度 ${seg.from.toFixed(2)}–${seg.to.toFixed(2)} m 改为 ${next.from.toFixed(2)}–${next.to.toFixed(2)} m`,
      apply: () => {
        seg.from = next.from
        seg.to = next.to
        commitRevalidate(pending.description)
      },
    }
    return { ok: true, affected, pending }
  }

  /** 更正箱格排放方向：只改视觉排列，深度数据不变，任何标记状态都不受影响 */
  function previewBoxDirection(
    boxId: string,
    direction: CoreBox['direction'],
  ): { ok: boolean; affected: CoreMarker[]; pending: PendingCorrection } {
    const box = boxById(boxId)!
    const pending: PendingCorrection = {
      description: `${box.name} 排放方向改为${direction === 'rtl' ? '从右往左' : '从左往右'}`,
      apply: () => {
        box.direction = direction
        // 方向不触及深度，标记无需重算，只记录更正历史
        const record: Correction = {
          id: nextId('C'),
          at: Date.now(),
          description: pending.description,
        }
        state.corrections.unshift(record)
        if (state.corrections.length > 30) state.corrections.length = 30
      },
    }
    return { ok: true, affected: [], pending }
  }

  function commitRevalidate(description: string) {
    for (let i = 0; i < state.markers.length; i++) {
      state.markers[i] = revalidateMarker(
        state.markers[i],
        state.segments,
        state.runs,
        state.boxes,
      )
    }
    const record: Correction = { id: nextId('C'), at: Date.now(), description }
    state.corrections.unshift(record)
    if (state.corrections.length > 30) state.corrections.length = 30
  }

  function applyPending(pending: PendingCorrection) {
    pending.apply()
  }

  // ---------- 查找清单 ----------
  const lookup = (iv: Interval): LookupResult =>
    buildLookup(iv, state.segments, state.runs, state.boxes)

  function runQuery(iv: Interval) {
    state.lastQuery = { from: iv.from, to: iv.to }
  }

  function resetAll() {
    const sample = buildSampleDataset()
    state.runs = sample.runs
    state.segments = sample.segments
    state.boxes = sample.boxes
    state.markers = []
    state.corrections = []
    state.lastQuery = null
    state.selectedSegmentId = null
    state.selectedBoxId = null
  }

  return {
    state,
    depthExtent,
    segmentById,
    runById,
    boxById,
    boxCells,
    alternativesOf,
    selectSegment,
    selectBox,
    addMarker,
    removeMarker,
    previewSegmentDepth,
    previewBoxDirection,
    applyPending,
    lookup,
    runQuery,
    resetAll,
  }
}
