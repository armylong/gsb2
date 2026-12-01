import type {
  AnalysisResult,
  Conflict,
  ConflictKind,
  Station,
  TimetableData,
  Train,
  TrainStop,
  TrackChoice,
  TurnaroundWarning,
} from './types'
import { overlaps, overlapRange, fmtTime } from './time'

interface BlockOcc {
  train: Train
  /** 区间两端车站 id（按线路顺序） */
  sectionId: string
  sectionLabel: string
  /** 进入区间时刻 = 上一站出发 */
  enter: number
  /** 完全离开区间时刻 = 下一站到达 */
  clear: number
  direction: Train['direction']
}

interface StationVisit {
  train: Train
  stop: TrainStop
  arrive: number
  depart: number
  effectiveTrack: TrackChoice
  auto: boolean
}

function sectionKey(stationIndex: Map<string, number>, a: string, b: string): string {
  // 统一按线路顺序命名，使上下行对同一区间生成相同 key
  const ia = stationIndex.get(a) ?? 0
  const ib = stationIndex.get(b) ?? 0
  return ia < ib ? `${a}|${b}` : `${b}|${a}`
}

/** 自动排路：同一站时间重叠的两列车，先到的走主线，后到的进副线 */
function resolveAutoTracks(station: Station, visits: StationVisit[]): void {
  const sorted = [...visits].sort((a, b) => a.arrive - b.arrive)
  let mainBusyUntil = -Infinity
  for (const v of sorted) {
    if (v.stop.track !== null) {
      v.effectiveTrack = v.stop.track
      v.auto = false
    } else {
      v.effectiveTrack = v.arrive < mainBusyUntil && station.hasSiding ? 'siding' : 'main'
      v.auto = true
    }
    if (v.effectiveTrack === 'main') mainBusyUntil = Math.max(mainBusyUntil, v.depart)
  }
}

function conflictId(kind: ConflictKind, loc: string, a: string, b: string): string {
  return [kind, loc, [a, b].sort().join('~')].join('|')
}

export function analyzeTimetable(data: TimetableData): AnalysisResult {
  const conflicts: Conflict[] = []
  const turnWarnings: TurnaroundWarning[] = []
  const stationMap = new Map(data.stations.map((s) => [s.id, s]))
  const stationIndex = new Map(data.stations.map((s, i) => [s.id, i]))
  const addConflict = (c: Omit<Conflict, 'id'>) => {
    const id = conflictId(c.kind, c.locationId, c.trainA, c.trainB)
    if (!conflicts.some((x) => x.id === id)) conflicts.push({ ...c, id })
  }

  // ---- 1. 收集区间占用与站内停留 ----
  const blockBySection = new Map<string, BlockOcc[]>()
  const visitsByStation = new Map<string, StationVisit[]>()

  for (const train of data.trains) {
    for (let i = 0; i < train.stops.length - 1; i++) {
      const cur = train.stops[i]
      const nxt = train.stops[i + 1]
      const occ: BlockOcc = {
        train,
        sectionId: sectionKey(stationIndex, cur.stationId, nxt.stationId),
        sectionLabel: `${stationMap.get(cur.stationId)?.name ?? cur.stationId}—${
          stationMap.get(nxt.stationId)?.name ?? nxt.stationId
        }`,
        enter: cur.depart,
        clear: nxt.arrive,
        direction: train.direction,
      }
      const list = blockBySection.get(occ.sectionId) ?? []
      list.push(occ)
      blockBySection.set(occ.sectionId, list)
    }
    for (const stop of train.stops) {
      const list = visitsByStation.get(stop.stationId) ?? []
      list.push({
        train,
        stop,
        arrive: stop.arrive,
        depart: Math.max(stop.depart, stop.arrive),
        effectiveTrack: 'main',
        auto: stop.track === null,
      })
      visitsByStation.set(stop.stationId, list)
    }
  }

  // ---- 2. 区间冲突：同向追踪间隔 / 相向碰面 ----
  for (const [sectionId, occs] of blockBySection) {
    const ordered = [...occs].sort((a, b) => a.enter - b.enter)
    for (let i = 0; i < ordered.length; i++) {
      for (let j = i + 1; j < ordered.length; j++) {
        const first = ordered[i]
        const second = ordered[j]
        if (first.direction === second.direction) {
          // 同向：后车进入距前车进入不足 headway，即追踪过近
          if (second.enter - first.enter < data.headwayMin) {
            const physicalOverlap = second.enter < first.clear
            const [s, e] = physicalOverlap
              ? overlapRange(first.enter, first.clear, second.enter, second.clear)
              : [second.enter, first.enter + data.headwayMin]
            addConflict({
              kind: 'headway',
              trainA: first.train.id,
              trainB: second.train.id,
              startMin: s,
              endMin: e,
              locationId: sectionId,
              locationLabel: first.sectionLabel,
              message: physicalOverlap
                ? `${second.train.code} 在 ${first.train.code} 尚未驶出 ${first.sectionLabel} 区间时就进入（间隔仅 ${
                    second.enter - first.enter
                  } 分钟），同向追尾风险`
                : `${second.train.code} 与 ${first.train.code} 在 ${first.sectionLabel} 区间追踪间隔 ${
                    second.enter - first.enter
                  } 分钟，小于规定的 ${data.headwayMin} 分钟`,
            })
          }
        } else if (overlaps(first.enter, first.clear, second.enter, second.clear)) {
          const [s, e] = overlapRange(first.enter, first.clear, second.enter, second.clear)
          addConflict({
            kind: 'headon',
            trainA: first.train.id,
            trainB: second.train.id,
            startMin: s,
            endMin: e,
            locationId: sectionId,
            locationLabel: first.sectionLabel,
            message: `上行 ${first.direction === 'up' ? first.train.code : second.train.code} 与下行 ${
              first.direction === 'down' ? first.train.code : second.train.code
            } 在单线区间 ${first.sectionLabel} 相向碰面（${fmtTime(s)}–${fmtTime(e)}），必须在其中一端的车站会车`,
          })
        }
      }
    }
  }

  // ---- 3. 站内冲突：按主线/副线资源分别判定 ----
  for (const station of data.stations) {
    const visits = visitsByStation.get(station.id) ?? []
    if (visits.length === 0) continue
    resolveAutoTracks(station, visits)
    const mainSlots = station.hasSiding ? 1 : station.capacity
    for (let i = 0; i < visits.length; i++) {
      for (let j = i + 1; j < visits.length; j++) {
        const a = visits[i]
        const b = visits[j]
        if (!overlaps(a.arrive, a.depart, b.arrive, b.depart)) continue
        const [s, e] = overlapRange(a.arrive, a.depart, b.arrive, b.depart)
        // 显式选择了不存在的副线（防御性，正常编辑流程会提前拦截）
        const invalidSiding =
          !station.hasSiding && (a.effectiveTrack === 'siding' || b.effectiveTrack === 'siding')
        const sameResource = a.effectiveTrack === b.effectiveTrack
        if (invalidSiding || (sameResource && (a.effectiveTrack === 'siding' || mainSlots < 2))) {
          const trackText = a.effectiveTrack === 'siding' || b.effectiveTrack === 'siding'
            ? '副线'
            : '站内唯一位置'
          addConflict({
            kind: 'station',
            trainA: a.train.id,
            trainB: b.train.id,
            startMin: s,
            endMin: e,
            locationId: station.id,
            locationLabel: station.name,
            message: invalidSiding
              ? `${station.name} 没有副线，${a.effectiveTrack === 'siding' ? a.train.code : b.train.code} 无法停进侧线`
              : `${a.train.code} 与 ${b.train.code} 在 ${fmtTime(s)}–${fmtTime(e)} 同时需要${
                  station.name
                }的${trackText}，该位置一次只能容纳一列车`,
          })
        }
      }
    }
  }

  // ---- 4. 同一模型车折返：只检查相邻两程，只提示后一程 ----
  const byEquipment = new Map<string, Train[]>()
  for (const t of data.trains) {
    const list = byEquipment.get(t.equipment) ?? []
    list.push(t)
    byEquipment.set(t.equipment, list)
  }
  for (const [equipment, trains] of byEquipment) {
    if (trains.length < 2) continue
    const ordered = [...trains].sort((a, b) => {
      const aEnd = Math.max(...a.stops.map((s) => s.arrive))
      const bEnd = Math.max(...b.stops.map((s) => s.arrive))
      return aEnd - bEnd
    })
    for (let i = 0; i < ordered.length - 1; i++) {
      const first = ordered[i]
      const second = ordered[i + 1]
      const firstEnd = first.stops[first.stops.length - 1]
      const secondStart = second.stops[0]
      if (firstEnd.stationId !== secondStart.stationId) continue
      const available = secondStart.depart - firstEnd.arrive
      if (available < first.turnMin) {
        turnWarnings.push({
          id: `turn|${equipment}|${first.id}|${second.id}`,
          equipment,
          firstTrain: first.id,
          secondTrain: second.id,
          stationId: firstEnd.stationId,
          firstArrive: firstEnd.arrive,
          secondDepart: secondStart.depart,
          available,
          required: first.turnMin,
          shortBy: first.turnMin - available,
        })
      }
    }
  }

  conflicts.sort((a, b) => a.startMin - b.startMin || a.kind.localeCompare(b.kind))
  turnWarnings.sort((a, b) => a.firstArrive - b.firstArrive)
  return { conflicts, turnWarnings }
}
