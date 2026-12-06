import { DIAGRAM, type Point } from './geometry'

export type PointCategory = 'calibration' | 'test'

export interface LayoutPoint {
  id: string
  kind: PointCategory
  label: string
  target: Point
}

export interface LayoutDefinition {
  id: string
  name: string
  calPoints: LayoutPoint[]
  testPoints: LayoutPoint[]
}

/** Move a logical target point by dx/dy, clamped inside the diagram. */
export function shiftPoint(p: Point, dx: number, dy: number): Point {
  return {
    x: Math.min(DIAGRAM.width - 12, Math.max(12, p.x + dx)),
    y: Math.min(DIAGRAM.height - 12, Math.max(12, p.y + dy)),
  }
}

/** Nine-point grid used for the 3x3 / 4-corner / 5-point skill variants. */
export function gridPoints(cols: number, rows: number, inset = 80): Point[] {
  const pts: Point[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = cols === 1 ? DIAGRAM.width / 2 : inset + (c * (DIAGRAM.width - inset * 2)) / (cols - 1)
      const y = rows === 1 ? DIAGRAM.height / 2 : inset + (r * (DIAGRAM.height - inset * 2)) / (rows - 1)
      pts.push({ x, y })
    }
  }
  return pts
}

const GRID = gridPoints(3, 3)

/** Test points are deliberately away from the calibration lattice (interleaved). */
export const TEST_TARGETS: Point[] = [
  { x: 260, y: 165 },
  { x: 740, y: 165 },
  { x: 260, y: 435 },
  { x: 740, y: 435 },
]

export const CAL_LABELS = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3'] as const
export const CORNER_LABELS = ['A1', 'A3', 'C1', 'C3'] as const
const EDGE_LABELS = ['A2', 'B1', 'B3', 'C1', 'C3'] as const

function buildCalibration(labels: readonly string[]): LayoutPoint[] {
  const byLabel = new Map<string, Point>()
  CAL_LABELS.forEach((label, i) => byLabel.set(label, GRID[i]))
  return labels.map((label) => ({
    id: `cal-${label}`,
    kind: 'calibration',
    label,
    target: byLabel.get(label) ?? GRID[0],
  }))
}

function buildTests(): LayoutPoint[] {
  return TEST_TARGETS.map((target, i) => ({
    id: `test-${i + 1}`,
    kind: 'test',
    label: `T${i + 1}`,
    target,
  }))
}

export const LAYOUTS: LayoutDefinition[] = [
  { id: 'grid9', name: '3×3 九点', calPoints: buildCalibration(CAL_LABELS), testPoints: buildTests() },
  { id: 'five', name: '5 点（四角 + 中心）', calPoints: buildCalibration(EDGE_LABELS), testPoints: buildTests() },
  { id: 'corners4', name: '4 点（只取四角）', calPoints: buildCalibration(CORNER_LABELS), testPoints: buildTests() },
]

export function findLayout(id: string): LayoutDefinition {
  return LAYOUTS.find((l) => l.id === id) ?? LAYOUTS[0]
}
