import type { TimetableData, TrackChoice, Train } from './types'

export type EditResult = { ok: true; data: TimetableData } | { ok: false; error: string }

function clone(data: TimetableData): TimetableData {
  return structuredClone(data)
}

/**
 * 修改某列车在某站的停留时长。
 * - scope='station'：只改本站出发时刻，其余点不动（相当于调整本站到开点）
 * - scope='cascade'：本站出发及之后所有到开时刻整体平移
 */
export function changeDwell(
  data: TimetableData,
  trainId: string,
  stationIndex: number,
  newDwell: number,
  scope: 'station' | 'cascade',
): EditResult {
  if (!Number.isFinite(newDwell) || newDwell < 0) {
    return { ok: false, error: '停留时长不能为负数' }
  }
  const next = clone(data)
  const train = next.trains.find((t) => t.id === trainId)
  if (!train) return { ok: false, error: `找不到车次 ${trainId}` }
  const stop = train.stops[stationIndex]
  if (!stop) return { ok: false, error: '该列车不经过这个站' }

  const delta = Math.round(newDwell) - (stop.depart - stop.arrive)
  stop.depart = stop.arrive + Math.round(newDwell)
  if (scope === 'cascade' && delta !== 0) {
    for (let i = stationIndex + 1; i < train.stops.length; i++) {
      train.stops[i].arrive += delta
      train.stops[i].depart += delta
    }
  }
  return { ok: true, data: next }
}

/**
 * 安排某列车在某站走主线还是停进副线；track=null 恢复自动排路。
 * 条件不允许时返回具体原因，不改数据。
 */
export function setTrack(
  data: TimetableData,
  trainId: string,
  stationIndex: number,
  track: TrackChoice | null,
): EditResult {
  const train = data.trains.find((t) => t.id === trainId)
  if (!train) return { ok: false, error: `找不到车次 ${trainId}` }
  const stop = train.stops[stationIndex]
  if (!stop) return { ok: false, error: '该列车不经过这个站' }
  const station = data.stations.find((s) => s.id === stop.stationId)
  if (!station) return { ok: false, error: '车站数据缺失' }

  if (track === 'siding') {
    if (!station.hasSiding) {
      return { ok: false, error: `${station.name} 站没有副线（只有一个停车位置），不能安排进侧线` }
    }
    if (stop.depart - stop.arrive <= 0) {
      return {
        ok: false,
        error: `${train.code} 在 ${station.name} 站通过不停车，只有停车会让时才能安排进副线`,
      }
    }
  }
  const next = clone(data)
  const target = next.trains.find((t) => t.id === trainId)!
  target.stops[stationIndex].track = track
  return { ok: true, data: next }
}

/** 整列车时刻整体平移（用于工具栏微调），单位分钟 */
export function shiftTrain(data: TimetableData, trainId: string, deltaMin: number): EditResult {
  const train = data.trains.find((t) => t.id === trainId)
  if (!train) return { ok: false, error: `找不到车次 ${trainId}` }
  const first = train.stops[0]
  if (first.arrive + deltaMin < 0) {
    return { ok: false, error: '平移后时刻会早于 00:00' }
  }
  const next = clone(data)
  for (const s of next.trains.find((t) => t.id === trainId)!.stops) {
    s.arrive += deltaMin
    s.depart += deltaMin
  }
  return { ok: true, data: next }
}

/** 图上定位用：车次折线的每个顶点 */
export interface TrainPathPoint {
  stationId: string
  /** 车站在线路上的序号（绘图 y 坐标） */
  stationPos: number
  arrive: number
  depart: number
  stopIndex: number
}

export function trainPath(data: TimetableData, train: Train): TrainPathPoint[] {
  return train.stops.map((stop, stopIndex) => ({
    stationId: stop.stationId,
    stationPos: data.stations.findIndex((s) => s.id === stop.stationId),
    arrive: stop.arrive,
    depart: stop.depart,
    stopIndex,
  }))
}
