import type { PatternDef, RegionDef } from '../types'
import { rectD } from './geometry'

// 九宫细条：5×5 网格，3 道主格之间夹着很细的经条、纬条与交点小格
const START = 26
const BIG = 108
const THIN = 12
const WIDTHS = [BIG, THIN, BIG, THIN, BIG]

const offsets: number[] = []
{
  let acc = START
  for (const w of WIDTHS) {
    offsets.push(acc)
    acc += w
  }
}

function cellKind(i: number, j: number): { group: string; thin: boolean } {
  const thinRow = i % 2 === 1
  const thinCol = j % 2 === 1
  if (!thinRow && !thinCol) return { group: '主格', thin: false }
  if (thinRow && thinCol) return { group: '交点小格', thin: true }
  if (thinRow) return { group: '横纬条', thin: true }
  return { group: '竖经条', thin: true }
}

function buildGrid(): RegionDef[] {
  const regions: RegionDef[] = []
  let no = 1
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      const x = offsets[j]
      const y = offsets[i]
      const w = WIDTHS[j]
      const h = WIDTHS[i]
      const kind = cellKind(i, j)
      regions.push({
        id: `g-${i}-${j}`,
        no: no++,
        d: rectD(x, y, w, h),
        labelX: x + w / 2,
        labelY: y + h / 2,
        group: kind.group,
        thin: kind.thin,
      })
    }
  }
  return regions
}

export const GRID_PATTERN: PatternDef = {
  id: 'grid9',
  name: '九宫细条',
  description: '九块主格被细经条、细纬条和交点小格隔开，共 25 个区域；细条只有 12 单位宽，适合练习分别点选与圈选。',
  baseColor: 'white',
  groups: ['主格', '横纬条', '竖经条', '交点小格'],
  regions: buildGrid(),
}
