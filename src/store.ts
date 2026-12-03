import { useMemo, useState } from 'react'
import { DEFAULT_RULES, SCENARIOS } from './data'
import { deriveEvents, deriveVerdict, findConflicts, relationOf } from './engine'
import type {
  ClassRules,
  Frame,
  GripState,
  Lane,
  Observation,
  Side,
  Verdict,
  ZoneRelation,
} from './types'

/** 可编辑的虚构事实字段（改后只影响所在跑道的标记与说明） */
export type FrameFactKey = 'incomingX' | 'outgoingX' | 'batonFront' | 'grip' | 'dropped'
export type ZoneFactKey = 'zoneStart' | 'zoneEnd'

export interface FactOverrides {
  zone?: Partial<Record<ZoneFactKey, number>>
  frames: Record<number, Partial<Pick<Frame, FrameFactKey>>>
  visibility?: Partial<Record<Side, Record<number, boolean>>>
}

export const GRIP_OPTIONS: { value: GripState; label: string }[] = [
  { value: 'incoming', label: '交棒人单持' },
  { value: 'joint', label: '两人共同持棒' },
  { value: 'outgoing', label: '接棒人单持' },
  { value: 'loose', label: '棒离手' },
]

let obsSeq = 0

export function useDrillStore() {
  const [scenarioId, setScenarioId] = useState(SCENARIOS[0]!.id)
  const [laneId, setLaneId] = useState(SCENARIOS[0]!.lanes[0]!.id)
  const [frameIndex, setFrameIndex] = useState(0)
  const [side, setSide] = useState<Side | 'both'>('both')
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () =>
      (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') as
        | 'light'
        | 'dark',
  )
  const [rules, setRules] = useState<ClassRules>(DEFAULT_RULES)
  const [overrides, setOverrides] = useState<Record<string, FactOverrides>>({})
  const [observations, setObservations] = useState<Record<string, Observation[]>>({})
  const [diffPair, setDiffPair] = useState<[number, number] | null>(null)

  const scenario = SCENARIOS.find((s) => s.id === scenarioId)!

  /** 应用虚构事实覆盖，得到当前生效的跑道数据 */
  const effectiveLane = useMemo<Lane>(() => {
    const raw = scenario.lanes.find((l) => l.id === laneId)!
    const ov = overrides[laneId]
    if (!ov) return raw
    return {
      ...raw,
      zone: {
        ...raw.zone,
        start: ov.zone?.zoneStart ?? raw.zone.start,
        end: ov.zone?.zoneEnd ?? raw.zone.end,
      },
      frames: raw.frames.map((f) => {
        const fo = ov.frames[f.index] ?? {}
        const vis = { ...f.visibility }
        if (ov.visibility?.inner?.[f.index] !== undefined)
          vis.inner = ov.visibility.inner[f.index]!
        if (ov.visibility?.outer?.[f.index] !== undefined)
          vis.outer = ov.visibility.outer[f.index]!
        const next: Frame = {
          ...f,
          ...fo,
          visibility: vis,
        }
        if (fo.batonFront !== undefined) {
          next.batonBack = Math.round((fo.batonFront - 0.5) * 100) / 100
        }
        return next
      }),
    }
  }, [scenario, laneId, overrides])

  const laneObservations = observations[laneId] ?? []

  /** 每次尝试的事件区间 + 判定（随事实/规则/观察自动重算） */
  const attemptResults = useMemo(() => {
    return effectiveLane.attempts.map((att) => {
      const { events, rejectedObs } = deriveEvents(effectiveLane, att.id, laneObservations, rules)
      const verdict: Verdict = deriveVerdict(effectiveLane, att.id, events, rules)
      return { attempt: att, events, rejectedObs, verdict }
    })
  }, [effectiveLane, laneObservations, rules])

  const conflicts = useMemo(() => findConflicts(effectiveLane), [effectiveLane])

  // ───── 操作 ─────

  function selectScenario(id: string) {
    const sc = SCENARIOS.find((s) => s.id === id)!
    setScenarioId(id)
    setLaneId(sc.lanes[0]!.id)
    setFrameIndex(0)
    setDiffPair(null)
  }

  function selectLane(id: string) {
    setLaneId(id)
    setFrameIndex(0)
    setDiffPair(null)
  }

  function editFrameFact(frameIdx: number, patch: Partial<Pick<Frame, FrameFactKey>>) {
    setOverrides((prev) => {
      const cur: FactOverrides = prev[laneId] ?? { frames: {} }
      const framePatch = { ...(cur.frames[frameIdx] ?? {}), ...patch }
      return {
        ...prev,
        [laneId]: { ...cur, frames: { ...cur.frames, [frameIdx]: framePatch } },
      }
    })
  }

  function editZoneFact(key: ZoneFactKey, value: number) {
    setOverrides((prev) => {
      const cur: FactOverrides = prev[laneId] ?? { frames: {} }
      const base = effectiveLane.zone
      const nextStart = key === 'zoneStart' ? value : cur.zone?.zoneStart ?? base.start
      const nextEnd = key === 'zoneEnd' ? value : cur.zone?.zoneEnd ?? base.end
      // 保持入口 ≤ 出口，避免反向区域
      const safe = key === 'zoneStart' ? Math.min(value, nextEnd) : Math.max(value, nextStart)
      return { ...prev, [laneId]: { ...cur, zone: { ...cur.zone, [key]: safe } } }
    })
  }

  function editVisibility(frameIdx: number, s: Side, value: boolean) {
    setOverrides((prev) => {
      const cur: FactOverrides = prev[laneId] ?? { frames: {} }
      return {
        ...prev,
        [laneId]: {
          ...cur,
          visibility: {
            ...cur.visibility,
            [s]: { ...(cur.visibility?.[s] ?? {}), [frameIdx]: value },
          },
        },
      }
    })
  }

  function resetLane() {
    setOverrides((prev) => {
      const next = { ...prev }
      delete next[laneId]
      return next
    })
    setObservations((prev) => {
      const next = { ...prev }
      delete next[laneId]
      return next
    })
    setDiffPair(null)
  }

  function addObservation(o: Omit<Observation, 'id' | 'createdAt'>) {
    const obs: Observation = { ...o, id: `obs-${++obsSeq}`, createdAt: Date.now() }
    setObservations((prev) => ({ ...prev, [laneId]: [...(prev[laneId] ?? []), obs] }))
  }

  function removeObservation(id: string) {
    setObservations((prev) => ({
      ...prev,
      [laneId]: (prev[laneId] ?? []).filter((o) => o.id !== id),
    }))
  }

  function toggleDiff(idx: number) {
    setDiffPair((cur) => {
      if (!cur) return [idx, idx]
      if (cur[0] === idx && cur[1] === idx) return null
      // 只允许相邻两帧；选新帧时以它为起点
      if (Math.abs(cur[1] - idx) === 1 && cur[0] === cur[1]) return [cur[1], idx]
      return [idx, idx]
    })
  }

  return {
    scenario,
    scenarios: SCENARIOS,
    lane: effectiveLane,
    rawLane: scenario.lanes.find((l) => l.id === laneId)!,
    laneId,
    frameIndex,
    setFrameIndex,
    side,
    setSide,
    theme,
    setTheme,
    rules,
    setRules,
    attemptResults,
    conflicts,
    observations: laneObservations,
    diffPair,
    toggleDiff,
    selectScenario,
    selectLane,
    editFrameFact,
    editZoneFact,
    editVisibility,
    resetLane,
    addObservation,
    removeObservation,
  }
}

export type DrillStore = ReturnType<typeof useDrillStore>

/** 当前帧棒与边线关系（复用引擎口径，随严格/宽松规则联动） */
export function currentRelation(store: DrillStore): ZoneRelation {
  const f = store.lane.frames[store.frameIndex]!
  return relationOf(f, store.lane.zone.start, store.lane.zone.end, store.rules.strictLine)
}
