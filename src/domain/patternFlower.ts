import type { PatternDef, RegionDef } from '../types'
import { circleD, petalD, polar, wedgeD } from './geometry'

const CX = 200
const CY = 200
const R_CENTER = 28
const R_INNER = 30
const R_PETAL_OUT = 150
/** 细楔外沿与花瓣瓣尖齐平，外圈从 152 开始，留 2 单位安全间距避免缝隙/压线 */
const R_WEDGE_OUT = 150
const R_OUTER_IN = 152
const R_OUTER_OUT = 192
const PETAL_HALF = 22
const STEP = 60

function buildFlower(): RegionDef[] {
  const regions: RegionDef[] = []
  let no = 1

  // 1：中心圆
  regions.push({
    id: 'f-center',
    no: no++,
    d: circleD(CX, CY, R_CENTER),
    labelX: CX,
    labelY: CY,
    group: '花心',
  })

  // 先构建瓣间细楔：取每个 60° 扇区的完整环形扇区（内圆到外圈底）。
  // 花瓣之后盖在其上，露出来的瓣间窄缝就是细楔；整圆因此没有任何空隙。
  // 标签统一放在 r=132、角度 mid+18：
  //  - 在楔子扇形 [mid-30, mid+30] 内部，不骑径向分界线；
  //  - r=132 处花瓣半角仅约 3.3°，标签角 mid+18 远离花瓣，不会被盖住；
  //  - r=132 < 外圈内径 152，不会被外圈压住。
  const LABEL_R = 132
  const LABEL_ANGLE_OFFSET = 18
  const wedges: RegionDef[] = []
  for (let k = 0; k < 6; k++) {
    const mid = -90 + k * STEP
    const a0 = mid - STEP / 2
    const a1 = mid + STEP / 2
    const labelAngle = mid + LABEL_ANGLE_OFFSET
    wedges.push({
      id: `f-wedge-${k}`,
      no: 0, // 编号在正式入列时分配
      d: wedgeD(CX, CY, R_INNER, R_WEDGE_OUT, a0, a1),
      labelX: polar(CX, CY, LABEL_R, labelAngle).x,
      labelY: polar(CX, CY, LABEL_R, labelAngle).y,
      group: '瓣间细楔',
      thin: true,
    })
  }

  // 2-7：六片花瓣（细楔在数据顺序上先入列，渲染时由组件按 thin 压到花瓣下层）
  for (let k = 0; k < 6; k++) {
    const mid = -90 + k * STEP
    regions.push({
      id: `f-petal-${k}`,
      no: no++,
      d: petalD(CX, CY, R_INNER, R_PETAL_OUT, mid, PETAL_HALF),
      labelX: polar(CX, CY, 100, mid).x,
      labelY: polar(CX, CY, 100, mid).y,
      group: '花瓣',
    })
  }

  // 8-13：花瓣之间的细楔
  for (const w of wedges) {
    regions.push({ ...w, no: no++ })
  }

  // 14-19：外圈细弧
  for (let k = 0; k < 6; k++) {
    const mid = -90 + k * STEP
    const a0 = mid - STEP / 2
    const a1 = mid + STEP / 2
    regions.push({
      id: `f-ring-${k}`,
      no: no++,
      d: wedgeD(CX, CY, R_OUTER_IN, R_OUTER_OUT, a0, a1),
      labelX: polar(CX, CY, 172, mid).x,
      labelY: polar(CX, CY, 172, mid).y,
      group: '外圈细弧',
      thin: true,
    })
  }

  return regions
}

export const FLOWER_PATTERN: PatternDef = {
  id: 'flower6',
  name: '六瓣花',
  description: '中心圆、六片花瓣、六条瓣间细楔和六段外圈细弧，共 19 个区域；细楔与细弧都很窄，靠圈选或放大后点选。',
  baseColor: 'white',
  groups: ['花心', '花瓣', '瓣间细楔', '外圈细弧'],
  regions: buildFlower(),
}
