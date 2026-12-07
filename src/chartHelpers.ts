import { Gap, Point, Series } from './types'
import { valueLinear } from './math'

export { valueLinear }

export function gapAt(gaps: Gap[], t: number): Gap | undefined {
  return gaps.find((g) => t > g.start && t < g.end)
}

export function gapHasPointsExport(s: Series, g: Gap): boolean {
  return s.points.some((p: Point) => p.t > g.start && p.t < g.end)
}
