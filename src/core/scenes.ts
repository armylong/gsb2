// 内置样稿：主路口 + 两个教学样例（图外消失点 / 共享角点改坏邻边）
import type { Edge, GroupId, Pt, ScenePreset, Vec } from './types'
import { dist, sub, mul, add } from './geometry'

let pidSeq = 0
const pid = (prefix: string): string => `${prefix}${(pidSeq++).toString(36)}`

function P(id: string, x: number, y: number): Pt {
  return { id, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 }
}

/** 从锚点 a 出发经过消失点 vp 的射线上，取 x = x 的点 */
function atX(a: Vec, vp: Vec, x: number): Vec {
  const t = (x - a.x) / (vp.x - a.x)
  return { x, y: a.y + t * (vp.y - a.y) }
}

/** 从锚点 a 出发经过消失点 vp 的射线上，取 y = y 的点 */
function atY(a: Vec, vp: Vec, y: number): Vec {
  const t = (y - a.y) / (vp.y - a.y)
  return { x: a.x + t * (vp.x - a.x), y }
}

/** 沿 a→vp 方向走 d 个世界单位 */
function along(a: Vec, vp: Vec, d: number): Vec {
  const L = dist(a, vp) || 1
  return add(a, mul(sub(vp, a), d / L))
}

interface Builder {
  points: Pt[]
  edges: Edge[]
  pt: (id: string, x: number, y: number) => Pt
  edge: (
    id: string,
    a: string,
    b: string,
    group: GroupId | null,
    label?: string,
    forceCheck?: boolean,
  ) => Edge
}

function builder(): Builder {
  const points: Pt[] = []
  const edges: Edge[] = []
  return {
    points,
    edges,
    pt(id, x, y) {
      const p = P(id, x, y)
      points.push(p)
      return p
    },
    edge(id, a, b, group, label, forceCheck) {
      const e: Edge = { id, a, b, group, label }
      if (forceCheck) e.forceCheck = true
      edges.push(e)
      return e
    },
  }
}

const PAPER = { w: 1200, h: 800 }

/** 样稿一：街角路口（默认参照大致正确，混入若干对不上的学生线） */
function buildCorner(): ScenePreset {
  pidSeq = 0
  const b = builder()
  const H = 300
  const VA: Vec = { x: 160, y: H }
  const VB: Vec = { x: 1040, y: H }

  // 街角近棱（竖直，被楼层线分成三段共享角点）
  const cT = b.pt('cT', 560, 168)
  const cM = b.pt('cM', 560, 372)
  const cB = b.pt('cB', 560, 566)

  // 左立面远棱 x=300，三个共线角点
  const lT = b.pt('lT', atX(cT, VA, 300).x, atX(cT, VA, 300).y)
  const lM = b.pt('lM', atX(cM, VA, 300).x, atX(cM, VA, 300).y)
  const lB = b.pt('lB', atX(cB, VA, 300).x, atX(cB, VA, 300).y)

  // 右立面远棱 x=840
  const rT = b.pt('rT', atX(cT, VB, 840).x, atX(cT, VB, 840).y)
  const rM = b.pt('rM', atX(cM, VB, 840).x, atX(cM, VB, 840).y)
  const rB = b.pt('rB', atX(cB, VB, 840).x, atX(cB, VB, 840).y)

  // 竖直棱（第三方向，自由线；分段以共享角点）
  b.edge('vC1', cT.id, cM.id, null, '街角近棱·上')
  b.edge('vC2', cM.id, cB.id, null, '街角近棱·下')
  b.edge('vL1', lT.id, lM.id, null, '左楼远棱·上')
  b.edge('vL2', lM.id, lB.id, null, '左楼远棱·下')
  b.edge('vR1', rT.id, rM.id, null, '右楼远棱·上')
  b.edge('vR2', rM.id, rB.id, null, '右楼远棱·下')

  // 两组严格收敛的立面边
  b.edge('aTop', cT.id, lT.id, 'A', '左檐口（应过 VP-A）')
  b.edge('aFloor', cM.id, lM.id, 'A', '左楼层线（应过 VP-A）')
  b.edge('aBase', cB.id, lB.id, 'A', '左墙脚线（应过 VP-A）')
  b.edge('bTop', cT.id, rT.id, 'B', '右檐口（应过 VP-B）')
  b.edge('bFloor', cM.id, rM.id, 'B', '右楼层线（应过 VP-B）')
  b.edge('bBase', cB.id, rB.id, 'B', '右墙脚线（应过 VP-B）')

  // 左立面一扇窗（上下沿都属于 A 组，侧边竖直）
  const wTR = b.pt('wTR', 492, 246)
  const wTL = b.pt('wTL', atX(wTR, VA, 402).x, atX(wTR, VA, 402).y)
  const wBR = b.pt('wBR', 492, 356)
  const wBL = b.pt('wBL', atX(wBR, VA, 402).x, atX(wBR, VA, 402).y)
  b.edge('aWinT', wTL.id, wTR.id, 'A', '左窗上沿')
  b.edge('aWinB', wBL.id, wBR.id, 'A', '左窗下沿')
  b.edge('vWinL', wTL.id, wBL.id, null, '窗左边（竖直）')
  b.edge('vWinR', wTR.id, wBR.id, null, '窗右边（竖直）')

  // —— 学生草图里故意画错的线（约 8° 方向偏差，延长线在水平线处错开约 70 单位）——
  // 左侧路口边线
  b.pt('badA1', 45, 760)
  b.pt('badA2', 150, 500)
  b.edge('badCurbA', 'badA1', 'badA2', 'A', '左路口边线（画偏了）')

  // 右侧路口边线（关于 x=600 镜像）
  b.pt('badB1', 1155, 760)
  b.pt('badB2', 1050, 500)
  b.edge('badCurbB', 'badB1', 'badB2', 'B', '右路口边线（画偏了）')

  // 过短的 B 组边（长度低于阈值，提示能否参与检查）
  b.pt('short1', 968, 520)
  b.pt('short2', 996, 512)
  b.edge('shortEdge', 'short1', 'short2', 'B', '一小段压线（太短）')

  // 近竖直却被归到 A 组的边（第三方向误归类）
  b.pt('nearV1', 118, 196)
  b.pt('nearV2', 126, 362)
  b.edge('nearVertical', 'nearV1', 'nearV2', 'A', '一根近竖直线（误归 A？）')

  // 自由线：路灯杆
  b.pt('pole1', 1092, 300)
  b.pt('pole2', 1092, 566)
  b.edge('lampPole', 'pole1', 'pole2', null, '路灯杆（竖直自由线）')

  return {
    id: 'corner',
    name: '街角路口',
    subtitle: '默认样稿 · 少量线段的两点透视路口',
    paper: PAPER,
    horizonY: H,
    vpX: { A: VA.x, B: VB.x },
    points: b.points,
    edges: b.edges,
    brief:
      '先拖动水平线（或输入 Y 坐标）确定视高，再拖动 VP-A / VP-B 让两组方向收敛。查看检查面板中哪些边的延长线对不上；短边与近竖直边会先提示能否参与。',
  }
}

/** 样稿二：消失点跑到画板外面（浅角度长线 + 图外参照标记） */
function buildOutsideVP(): ScenePreset {
  pidSeq = 0
  const b = builder()
  const H = 300
  const VA: Vec = { x: -560, y: H }
  const VB: Vec = { x: 1580, y: H }

  const cT = b.pt('oCT', 620, 214)
  const cM = b.pt('oCM', 620, 452)
  const cB = b.pt('oCB', 620, 632)

  const lT = b.pt('oLT', atX(cT, VA, 190).x, atX(cT, VA, 190).y)
  const lM = b.pt('oLM', atX(cM, VA, 190).x, atX(cM, VA, 190).y)
  const lB = b.pt('oLB', atX(cB, VA, 190).x, atX(cB, VA, 190).y)

  const rT = b.pt('oRT', atX(cT, VB, 1010).x, atX(cT, VB, 1010).y)
  const rM = b.pt('oRM', atX(cM, VB, 1010).x, atX(cM, VB, 1010).y)
  const rB = b.pt('oRB', atX(cB, VB, 1010).x, atX(cB, VB, 1010).y)

  b.edge('ovC1', cT.id, cM.id, null, '街角近棱·上')
  b.edge('ovC2', cM.id, cB.id, null, '街角近棱·下')
  b.edge('ovL1', lT.id, lM.id, null, '左侧远棱·上')
  b.edge('ovL2', lM.id, lB.id, null, '左侧远棱·下')
  b.edge('ovR1', rT.id, rM.id, null, '右侧远棱·上')
  b.edge('ovR2', rM.id, rB.id, null, '右侧远棱·下')

  b.edge('oA1', cT.id, lT.id, 'A', '左长檐口（收敛到图外 VP-A）')
  b.edge('oA2', cM.id, lM.id, 'A', '左楼层线')
  b.edge('oA3', cB.id, lB.id, 'A', '左墙脚')
  b.edge('oB1', cT.id, rT.id, 'B', '右长檐口（收敛到图外 VP-B）')
  b.edge('oB2', cM.id, rM.id, 'B', '右楼层线')
  b.edge('oB3', cB.id, rB.id, 'B', '右墙脚')

  // 两条路口道路边线：端点严格落在指向图外 VP 的直线上
  const rdA1 = b.pt('rdA1', 0, 636)
  const rdA2 = b.pt('rdA2', atY(rdA1, VA, 780).x, 780)
  b.edge('roadA', 'rdA1', 'rdA2', 'A', '左侧道路边线（延长后指向图外）')
  const rdB1 = b.pt('rdB1', 1200, 594)
  const rdB2 = b.pt('rdB2', atY(rdB1, VB, 780).x, 780)
  b.edge('roadB', 'rdB1', 'rdB2', 'B', '右侧道路边线（延长后指向图外）')

  // 一条画偏的 A 组浅长线（小角度误差，图外 VP 会把偏差在延长线上放大）
  b.pt('oBad1', 150, 540)
  b.pt('oBad2', 566, 657)
  b.edge('oBad', 'oBad1', 'oBad2', 'A', '一条画偏的长边线')

  // 远处的小竖牌（自由线）
  b.pt('sign1', 250, 470)
  b.pt('sign2', 250, 560)
  b.edge('sign', 'sign1', 'sign2', null, '路边告示牌（竖直）')

  return {
    id: 'outside-vp',
    name: '样稿 · 消失点在图外',
    subtitle: 'VP-A / VP-B 均在画板之外，靠边缘参照标记判读',
    paper: PAPER,
    horizonY: H,
    vpX: { A: VA.x, B: VB.x },
    points: b.points,
    edges: b.edges,
    brief:
      '两个消失点都在画纸外（VP-A x=-560，VP-B x=1580）。画板边缘会给出方向箭头与坐标参照；延长线越出画纸后仍指向消失点。注意浅角度长线上的微小手画误差会被拉得很明显。',
  }
}

/** 样稿三：共享角点被拖动后改坏了邻边，且保留共用角点会产生冲突 */
function buildSharedCorner(): ScenePreset {
  pidSeq = 0
  const b = builder()
  const H = 300
  const VA: Vec = { x: 210, y: H }
  const VB: Vec = { x: 990, y: H }

  // 正确布局：中央共用街角 C 与左右远棱
  const C = b.pt('sC', 600, 200)
  const Cm = b.pt('sCm', 600, 400)
  const Cb = b.pt('sCb', 600, 580)

  const Ltop = b.pt('sLT', atX(C, VA, 320).x, atX(C, VA, 320).y)
  const Lmid = b.pt('sLM', atX(Cm, VA, 320).x, atX(Cm, VA, 320).y)
  const Lbot = b.pt('sLB', atX(Cb, VA, 320).x, atX(Cb, VA, 320).y)

  const Rtop = b.pt('sRT', atX(C, VB, 880).x, atX(C, VB, 880).y)
  const Rmid = b.pt('sRM', atX(Cm, VB, 880).x, atX(Cm, VB, 880).y)
  const Rbot = b.pt('sRB', atX(Cb, VB, 880).x, atX(Cb, VB, 880).y)

  // 模拟「学生把共享角点 C 拖坏」：C 从 (600,200) 被拖到 (652,236)
  // 该点同时是 A 檐口、B 檐口、中央竖棱的端点
  C.x = 652
  C.y = 236

  b.edge('sVC1', C.id, Cm.id, null, '共享角点下的竖棱（被带歪）')
  b.edge('sVC2', Cm.id, Cb.id, null, '中央竖棱·下')
  b.edge('sVL1', Ltop.id, Lmid.id, null, '左远棱·上')
  b.edge('sVL2', Lmid.id, Lbot.id, null, '左远棱·下')
  b.edge('sVR1', Rtop.id, Rmid.id, null, '右远棱·上')
  b.edge('sVR2', Rmid.id, Rbot.id, null, '右远棱·下')

  // C 被拖坏后，两条檐口都对不上；其余楼层/墙脚仍正确
  b.edge('sA1', C.id, Ltop.id, 'A', '左檐口（共用角点被拖坏）')
  b.edge('sA2', Cm.id, Lmid.id, 'A', '左楼层线（仍正确）')
  b.edge('sA3', Cb.id, Lbot.id, 'A', '左墙脚（仍正确）')
  b.edge('sB1', C.id, Rtop.id, 'B', '右檐口（同一角点，被邻边连累）')
  b.edge('sB2', Cm.id, Rmid.id, 'B', '右楼层线（仍正确）')
  b.edge('sB3', Cb.id, Rbot.id, 'B', '右墙脚（仍正确）')

  // 一条从左楼层共用角点 Lmid 伸出的学生线：归 A 组但方向画偏约 8°，
  // 与仍然正确的 sA2 共用 Lmid —— 自由拟合时两个解会在该角点上冲突
  const X = b.pt('sX', 170, 312)
  b.edge('sA4', Lmid.id, X.id, 'A', '从楼层角点伸出的偏线（与 sA2 共用角点）')

  return {
    id: 'shared-corner',
    name: '样稿 · 共享角点改坏邻边',
    subtitle: '拖动一个共用角点后，A/B 两组邻边同时失准',
    paper: PAPER,
    horizonY: H,
    vpX: { A: VA.x, B: VB.x },
    points: b.points,
    edges: b.edges,
    brief:
      '中央角点 sC 同时属于左檐口 sA1、右檐口 sB1 和竖棱 sVC1：把它从 (600,200) 拖到 (652,236) 后，两条方向组的邻边一起失准。另一条偏线 sA4 与正确的 sA2 共用楼层角点 sLM。打开「检查修正」对 A 组生成计划：默认两端拟合会在 sLM 报共享角点冲突；勾选「保留共用角点」后 sC、sLT 等被锁定，失准的 sA1 会报两端固定冲突——面板会列出具体是哪几条线。',
  }
}

export const SCENE_PRESETS: ScenePreset[] = [
  buildCorner(),
  buildOutsideVP(),
  buildSharedCorner(),
]

export function getPreset(id: string): ScenePreset {
  return SCENE_PRESETS.find((s) => s.id === id) ?? SCENE_PRESETS[0]
}

// 供调试/自检使用的无副作用引用（避免未使用告警）
export const __sceneUtils = { atX, atY, along, pid }
