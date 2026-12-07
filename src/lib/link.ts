import type { RulerState } from './types'

/**
 * 可复用链接的状态编解码。
 * 只承载「优先单位 + 选中读数 + 选中区间 + 观察精度」，
 * 全部使用基准单位数值，打开链接的人用任何默认配置都能还原同一读数。
 */
export interface SharedViewState extends RulerState {
  unitId: string
  precision: number
}

export function encodeStateToQuery(state: SharedViewState): string {
  const params = new URLSearchParams()
  params.set('unit', state.unitId)
  params.set('precision', String(state.precision))
  if (state.marker !== null && Number.isFinite(state.marker)) {
    params.set('marker', trimNumber(state.marker))
  }
  if (state.range) {
    params.set('from', trimNumber(state.range.from))
    params.set('to', trimNumber(state.range.to))
  }
  return params.toString()
}

/**
 * 从 query string 解析状态。非法/缺失字段被静默丢弃，
 * 区间端点允许越界（组件会按真实数值裁剪绘制并显示越界读数）。
 */
export function parseStateFromQuery(search: string): Partial<SharedViewState> {
  const params = new URLSearchParams(search)
  const result: Partial<SharedViewState> = {}

  const unit = params.get('unit')
  if (unit) result.unitId = unit

  const precisionRaw = params.get('precision')
  if (precisionRaw !== null) {
    const precision = Number(precisionRaw)
    if (Number.isInteger(precision) && precision >= 0 && precision <= 9) {
      result.precision = precision
    }
  }

  // 注意：必须先判 null —— Number(null) === 0，会把缺失参数误判成零值
  const markerRaw = params.get('marker')
  if (markerRaw !== null) {
    const marker = Number(markerRaw)
    if (Number.isFinite(marker)) result.marker = marker
  }

  const fromRaw = params.get('from')
  const toRaw = params.get('to')
  if (fromRaw !== null && toRaw !== null) {
    const from = Number(fromRaw)
    const to = Number(toRaw)
    if (Number.isFinite(from) && Number.isFinite(to)) {
      result.range = { from: Math.min(from, to), to: Math.max(from, to) }
    }
  }
  return result
}

/** 拼出当前 origin + path 下的完整可复用链接 */
export function buildShareUrl(base: string, state: SharedViewState): string {
  const url = new URL(base)
  url.search = encodeStateToQuery(state)
  return url.toString()
}

function trimNumber(x: number): string {
  // 最多保留 9 位有效小数，去掉浮点尾噪，链接保持简短
  return Number(x.toFixed(9)).toString()
}
