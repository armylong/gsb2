// 虚构样衣「简形上衣 J-01」的纸样目录（本地内置，无需现成纸样文件）。
// 三块裁片：前片 front、后片 back、袖片 sleeve。
// 坐标单位 cm；坐标方向 y 向下，与 SVG 一致。
import type { DimDef, EdgeDef, NotchDef, PairingDef, PieceDef, PieceId, Pt, SizeId } from './types'

export const SIZE_ORDER: SizeId[] = ['base', 'L', 'XL']

export const SIZE_META: Record<SizeId, { label: string; code: string; color: string; name: string }> = {
  base: { label: '基础号', code: 'M · 160/84A', color: '#2563eb', name: '基础 M' },
  L: { label: '放大号 1', code: 'L · 165/88A', color: '#0d9488', name: '放大 L' },
  XL: { label: '放大号 2', code: 'XL · 170/92A', color: '#9333ea', name: '加大 XL' },
}

export const TRIAL_COLOR = '#db2777'

export const DIMS: DimDef[] = [
  { key: 'bust', label: '成品胸围', unit: 'cm', values: { base: 96, L: 100, XL: 104 } },
  { key: 'shoulder', label: '肩宽', unit: 'cm', values: { base: 38.5, L: 39.7, XL: 40.9 } },
  { key: 'sleeveLen', label: '袖长', unit: 'cm', values: { base: 56, L: 57.2, XL: 58.4 } },
  { key: 'length', label: '衣长', unit: 'cm', values: { base: 64, L: 65.2, XL: 66.4 } },
]

export const DIM_MAP: Record<string, DimDef> = Object.fromEntries(DIMS.map((d) => [d.key, d]))

// ---------------------------------------------------------------------------
// 基础号(M)定位点坐标
// ---------------------------------------------------------------------------
export const BASE_POINTS: Record<string, Pt> = {
  // ---- 前片 ----
  F_NECK_CF: { x: 0, y: 0.5 }, // 前中领窝
  F_NECK_MID: { x: 3.4, y: 1.9 }, // 前领弧线中控制点
  F_SNP: { x: 7.0, y: 0.8 }, // 前颈点(肩缝起端)
  F_SH_MID: { x: 12.6, y: 1.7 }, // 前肩线中点
  F_SP: { x: 18.2, y: 2.6 }, // 前肩点 / 袖窿起端
  F_AH1: { x: 20.0, y: 6.6 }, // 前袖窿外鼓点
  F_AH2: { x: 19.2, y: 10.6 }, // 前袖窿下弧点
  F_UA: { x: 15.5, y: 13.0 }, // 前腋点(侧缝/袖窿交点)
  F_SIDE_MID1: { x: 16.0, y: 22.0 }, // 前侧缝腰位控制点
  F_SIDE_MID2: { x: 16.9, y: 31.5 }, // 前侧缝臀位控制点
  F_HEM_SIDE: { x: 17.5, y: 41.0 }, // 前下摆侧端点
  F_HEM_MID: { x: 8.6, y: 41.6 }, // 前下摆弧中点
  F_CF_HEM: { x: 0, y: 41.2 }, // 前中下摆点
  F_CF_MID: { x: 0, y: 21.0 }, // 前中线上的辅助定位点
  // ---- 后片 ----
  B_NECK_CF: { x: 0, y: 0.2 }, // 后中领窝(浅领)
  B_NECK_MID: { x: 3.2, y: 0.9 },
  B_SNP: { x: 7.6, y: 0.4 }, // 后颈点
  B_SH_MID: { x: 13.2, y: 1.3 },
  B_SP: { x: 18.8, y: 2.2 }, // 后肩点
  B_AH1: { x: 20.4, y: 6.4 },
  B_AH2: { x: 19.8, y: 10.6 },
  B_UA: { x: 16.6, y: 13.2 }, // 后腋点
  B_HEM_SIDE: { x: 18.6, y: 41.2 }, // 后下摆侧端点（后片侧缝定义方向的起点）
  B_SIDE_MID1: { x: 18.0, y: 32.2 },
  B_SIDE_MID2: { x: 17.2, y: 22.6 },
  B_HEM_MID: { x: 9.0, y: 41.8 },
  B_CF_HEM: { x: 0, y: 41.4 },
  B_CF_MID: { x: 0, y: 21.2 },
  // ---- 袖片（整片袖，左右袖山合一） ----
  S_CROWN: { x: 0, y: 0 }, // 袖山顶点(对肩缝)
  S_CF1: { x: 2.2, y: 1.2 }, // 前袖山上段
  S_CF2: { x: 5.6, y: 4.6 }, // 前袖山下段
  S_UA_F: { x: 8.2, y: 9.4 }, // 前袖腋点
  S_UF_MID: { x: 10.0, y: 27.0 }, // 前袖内缝控制点
  S_CUFF_F: { x: 11.6, y: 46.0 }, // 前袖口端点
  S_CUFF_MID: { x: 0, y: 46.6 }, // 袖口中点
  S_CUFF_B: { x: -11.6, y: 46.0 }, // 后袖口端点
  S_UB_MID: { x: -10.0, y: 27.0 }, // 后袖内缝控制点
  S_UA_B: { x: -8.4, y: 9.6 }, // 后袖腋点
  S_CB2: { x: -5.6, y: 4.6 }, // 后袖山下段
  S_CB1: { x: -2.2, y: 1.2 }, // 后袖山上段
}

/** 每放一个号档(step=1→L, step=2→XL)各点的增量(cm)；配对缝边的对应端点增量保持一致 */
export const GRADE_STEP: Record<string, Pt> = {
  F_NECK_CF: { x: 0, y: 0.15 },
  F_NECK_MID: { x: 0.25, y: 0.1 },
  F_SNP: { x: 0.35, y: 0.05 },
  F_SH_MID: { x: 0.45, y: 0.1 },
  F_SP: { x: 0.55, y: 0.15 },
  F_AH1: { x: 0.5, y: 0.25 },
  F_AH2: { x: 0.45, y: 0.3 },
  F_UA: { x: 0.35, y: 0.35 },
  F_SIDE_MID1: { x: 0.3, y: 0.5 },
  F_SIDE_MID2: { x: 0.35, y: 0.55 },
  F_HEM_SIDE: { x: 0.4, y: 0.6 },
  F_HEM_MID: { x: 0.2, y: 0.6 },
  F_CF_HEM: { x: 0, y: 0.6 },
  F_CF_MID: { x: 0, y: 0.5 },
  B_NECK_CF: { x: 0, y: 0.1 },
  B_NECK_MID: { x: 0.25, y: 0.08 },
  B_SNP: { x: 0.35, y: 0.05 },
  B_SH_MID: { x: 0.45, y: 0.1 },
  B_SP: { x: 0.55, y: 0.15 },
  B_AH1: { x: 0.5, y: 0.25 },
  B_AH2: { x: 0.45, y: 0.3 },
  B_UA: { x: 0.35, y: 0.35 },
  B_HEM_SIDE: { x: 0.4, y: 0.6 },
  B_SIDE_MID1: { x: 0.35, y: 0.55 },
  B_SIDE_MID2: { x: 0.3, y: 0.5 },
  B_HEM_MID: { x: 0.2, y: 0.6 },
  B_CF_HEM: { x: 0, y: 0.6 },
  B_CF_MID: { x: 0, y: 0.5 },
  S_CROWN: { x: 0, y: 0 },
  S_CF1: { x: 0.08, y: 0.06 },
  S_CF2: { x: 0.12, y: 0.1 },
  S_UA_F: { x: 0.18, y: 0.2 },
  S_UF_MID: { x: 0.3, y: 0.5 },
  S_CUFF_F: { x: 0.4, y: 0.7 },
  S_CUFF_MID: { x: 0, y: 0.7 },
  S_CUFF_B: { x: -0.4, y: 0.7 },
  S_UB_MID: { x: -0.3, y: 0.5 },
  S_UA_B: { x: -0.18, y: 0.2 },
  S_CB2: { x: -0.12, y: 0.1 },
  S_CB1: { x: -0.08, y: 0.06 },
}

// ---------------------------------------------------------------------------
// 裁片 / 缝边 / 缺口 / 配对
// ---------------------------------------------------------------------------
export const PIECES: PieceDef[] = [
  {
    id: 'front',
    label: '前片',
    short: '前',
    offset: { x: 10, y: 16 },
    points: [
      { id: 'F_NECK_CF', label: '前中领窝', piece: 'front', role: 'endpoint' },
      { id: 'F_NECK_MID', label: '前领弧点', piece: 'front', role: 'anchor' },
      { id: 'F_SNP', label: '前颈点', piece: 'front', role: 'endpoint' },
      { id: 'F_SH_MID', label: '前肩中点', piece: 'front', role: 'anchor' },
      { id: 'F_SP', label: '前肩点', piece: 'front', role: 'endpoint' },
      { id: 'F_AH1', label: '前袖窿上点', piece: 'front', role: 'anchor' },
      { id: 'F_AH2', label: '前袖窿下点', piece: 'front', role: 'anchor' },
      { id: 'F_UA', label: '前腋点', piece: 'front', role: 'endpoint' },
      { id: 'F_SIDE_MID1', label: '前侧腰点', piece: 'front', role: 'anchor' },
      { id: 'F_SIDE_MID2', label: '前侧臀点', piece: 'front', role: 'anchor' },
      { id: 'F_HEM_SIDE', label: '前下摆侧角', piece: 'front', role: 'endpoint' },
      { id: 'F_HEM_MID', label: '前下摆弧点', piece: 'front', role: 'anchor' },
      { id: 'F_CF_HEM', label: '前中下摆点', piece: 'front', role: 'endpoint' },
      { id: 'F_CF_MID', label: '前中线定位点', piece: 'front', role: 'interior' },
    ],
    edges: [
      { id: 'F.neck', piece: 'front', label: '前领窝弧', anchors: ['F_NECK_CF', 'F_NECK_MID', 'F_SNP'], smooth: true },
      { id: 'F.shoulder', piece: 'front', label: '前肩缝', anchors: ['F_SNP', 'F_SH_MID', 'F_SP'], smooth: true },
      { id: 'F.armhole', piece: 'front', label: '前袖窿弧', anchors: ['F_SP', 'F_AH1', 'F_AH2', 'F_UA'], smooth: true },
      { id: 'F.side', piece: 'front', label: '前侧缝', anchors: ['F_UA', 'F_SIDE_MID1', 'F_SIDE_MID2', 'F_HEM_SIDE'], smooth: true },
      { id: 'F.hem', piece: 'front', label: '前下摆弧', anchors: ['F_HEM_SIDE', 'F_HEM_MID', 'F_CF_HEM'], smooth: true },
      { id: 'F.cf', piece: 'front', label: '前中线', anchors: ['F_CF_HEM', 'F_CF_MID', 'F_NECK_CF'], smooth: false },
    ],
    outline: [
      { edge: 'F.neck' },
      { edge: 'F.shoulder' },
      { edge: 'F.armhole' },
      { edge: 'F.side' },
      { edge: 'F.hem' },
      { edge: 'F.cf' },
    ],
  },
  {
    id: 'back',
    label: '后片',
    short: '后',
    offset: { x: 46, y: 16 },
    points: [
      { id: 'B_NECK_CF', label: '后中领窝', piece: 'back', role: 'endpoint' },
      { id: 'B_NECK_MID', label: '后领弧点', piece: 'back', role: 'anchor' },
      { id: 'B_SNP', label: '后颈点', piece: 'back', role: 'endpoint' },
      { id: 'B_SH_MID', label: '后肩中点', piece: 'back', role: 'anchor' },
      { id: 'B_SP', label: '后肩点', piece: 'back', role: 'endpoint' },
      { id: 'B_AH1', label: '后袖窿上点', piece: 'back', role: 'anchor' },
      { id: 'B_AH2', label: '后袖窿下点', piece: 'back', role: 'anchor' },
      { id: 'B_UA', label: '后腋点', piece: 'back', role: 'endpoint' },
      { id: 'B_HEM_SIDE', label: '后下摆侧角', piece: 'back', role: 'endpoint' },
      { id: 'B_SIDE_MID1', label: '后侧腰点', piece: 'back', role: 'anchor' },
      { id: 'B_SIDE_MID2', label: '后侧臀点', piece: 'back', role: 'anchor' },
      { id: 'B_HEM_MID', label: '后下摆弧点', piece: 'back', role: 'anchor' },
      { id: 'B_CF_HEM', label: '后中下摆点', piece: 'back', role: 'endpoint' },
      { id: 'B_CF_MID', label: '后中线定位点', piece: 'back', role: 'interior' },
    ],
    edges: [
      { id: 'B.neck', piece: 'back', label: '后领窝弧', anchors: ['B_NECK_CF', 'B_NECK_MID', 'B_SNP'], smooth: true },
      { id: 'B.shoulder', piece: 'back', label: '后肩缝', anchors: ['B_SNP', 'B_SH_MID', 'B_SP'], smooth: true },
      { id: 'B.armhole', piece: 'back', label: '后袖窿弧', anchors: ['B_SP', 'B_AH1', 'B_AH2', 'B_UA'], smooth: true },
      // 注意方向：后片侧缝按「下摆侧角 → 腰 → 臀 → 腋点」定义，与前侧缝(腋点→下摆)相反，
      // 因此与前侧缝配对时 reverse=true —— 这是样例中那块反向对照的裁片边。
      { id: 'B.side', piece: 'back', label: '后侧缝(反向定义)', anchors: ['B_HEM_SIDE', 'B_SIDE_MID1', 'B_SIDE_MID2', 'B_UA'], smooth: true },
      { id: 'B.hem', piece: 'back', label: '后下摆弧', anchors: ['B_HEM_SIDE', 'B_HEM_MID', 'B_CF_HEM'], smooth: true },
      { id: 'B.cf', piece: 'back', label: '后中线', anchors: ['B_CF_HEM', 'B_CF_MID', 'B_NECK_CF'], smooth: false },
    ],
    outline: [
      { edge: 'B.neck' },
      { edge: 'B.shoulder' },
      { edge: 'B.armhole' },
      { edge: 'B.side', reverse: true }, // 闭合轮廓行走时把反向定义的侧缝翻回 腋点→下摆
      { edge: 'B.hem' },
      { edge: 'B.cf' },
    ],
  },
  {
    id: 'sleeve',
    label: '袖片',
    short: '袖',
    offset: { x: 106, y: 18 },
    points: [
      { id: 'S_CROWN', label: '袖山顶点', piece: 'sleeve', role: 'endpoint' },
      { id: 'S_CF1', label: '前袖山上点', piece: 'sleeve', role: 'anchor' },
      { id: 'S_CF2', label: '前袖山下点', piece: 'sleeve', role: 'anchor' },
      { id: 'S_UA_F', label: '前袖腋点', piece: 'sleeve', role: 'endpoint' },
      { id: 'S_UF_MID', label: '前袖内缝点', piece: 'sleeve', role: 'anchor' },
      { id: 'S_CUFF_F', label: '前袖口点', piece: 'sleeve', role: 'endpoint' },
      { id: 'S_CUFF_MID', label: '袖口中点', piece: 'sleeve', role: 'anchor' },
      { id: 'S_CUFF_B', label: '后袖口点', piece: 'sleeve', role: 'endpoint' },
      { id: 'S_UB_MID', label: '后袖内缝点', piece: 'sleeve', role: 'anchor' },
      { id: 'S_UA_B', label: '后袖腋点', piece: 'sleeve', role: 'endpoint' },
      { id: 'S_CB2', label: '后袖山下点', piece: 'sleeve', role: 'anchor' },
      { id: 'S_CB1', label: '后袖山上点', piece: 'sleeve', role: 'anchor' },
    ],
    edges: [
      { id: 'S.capFront', piece: 'sleeve', label: '袖山前半弧', anchors: ['S_CROWN', 'S_CF1', 'S_CF2', 'S_UA_F'], smooth: true },
      { id: 'S.underFront', piece: 'sleeve', label: '前袖内缝', anchors: ['S_UA_F', 'S_UF_MID', 'S_CUFF_F'], smooth: true },
      { id: 'S.cuff', piece: 'sleeve', label: '袖口弧', anchors: ['S_CUFF_F', 'S_CUFF_MID', 'S_CUFF_B'], smooth: true },
      { id: 'S.underBack', piece: 'sleeve', label: '后袖内缝', anchors: ['S_CUFF_B', 'S_UB_MID', 'S_UA_B'], smooth: true },
      { id: 'S.capBack', piece: 'sleeve', label: '袖山后半弧', anchors: ['S_CROWN', 'S_CB1', 'S_CB2', 'S_UA_B'], smooth: true },
    ],
    outline: [
      { edge: 'S.capFront' },
      { edge: 'S.underFront' },
      { edge: 'S.cuff' },
      { edge: 'S.underBack' },
      { edge: 'S.capBack', reverse: true }, // 轮廓闭合行走：腋点→山顶
    ],
  },
]

export const PIECE_MAP: Record<PieceId, PieceDef> = Object.fromEntries(PIECES.map((p) => [p.id, p])) as Record<PieceId, PieceDef>

export const EDGE_MAP: Record<string, EdgeDef> = Object.fromEntries(PIECES.flatMap((p) => p.edges.map((e) => [e.id, e])))

export const POINT_DEF_MAP: Record<string, { def: import('./types').PointDef; piece: PieceDef }> = Object.fromEntries(
  PIECES.flatMap((p) => p.points.map((d) => [d.id, { def: d, piece: p }])),
)

// 缺口：名义距离均沿所属边的定义方向、从 anchors[0] 端量起。
export const NOTCHES: NotchDef[] = [
  // 肩缝一对（同向）
  { id: 'N_F_SH', edge: 'F.shoulder', label: '肩对刀', matchKey: 'sh_notch', fromStartCm: 6.0 },
  { id: 'N_B_SH', edge: 'B.shoulder', label: '肩对刀', matchKey: 'sh_notch', fromStartCm: 6.0 },
  // 侧缝一对（反向）：前侧缝从腋点量 12/21；后侧缝定义方向从下摆量，
  // 腰位/臀位名义距离按后片侧缝实际弧长配平为 16.07/7.07，
  // 反向映射后都从「腋点端」精确量为 12/21。
  { id: 'N_F_S_W', edge: 'F.side', label: '腰位对刀', matchKey: 'side_waist', fromStartCm: 12.0 },
  { id: 'N_B_S_W', edge: 'B.side', label: '腰位对刀', matchKey: 'side_waist', fromStartCm: 16.07 },
  { id: 'N_F_S_H', edge: 'F.side', label: '臀位对刀', matchKey: 'side_hip', fromStartCm: 21.0 },
  { id: 'N_B_S_H', edge: 'B.side', label: '臀位对刀', matchKey: 'side_hip', fromStartCm: 7.07 },
  // 前袖窿 / 袖山前半
  { id: 'N_F_AH', edge: 'F.armhole', label: '前袖窿对刀', matchKey: 'ahf_q', fromStartCm: 6.2 },
  { id: 'N_S_CF', edge: 'S.capFront', label: '前袖山对刀', matchKey: 'ahf_q', fromStartCm: 6.2 },
  // 后袖窿 / 袖山后半
  { id: 'N_B_AH', edge: 'B.armhole', label: '后袖窿对刀', matchKey: 'ahb_q', fromStartCm: 6.4 },
  { id: 'N_S_CB', edge: 'S.capBack', label: '后袖山对刀', matchKey: 'ahb_q', fromStartCm: 6.4 },
]

export const NOTCH_MAP: Record<string, NotchDef> = Object.fromEntries(NOTCHES.map((n) => [n.id, n]))
export const NOTCHES_BY_EDGE: Record<string, NotchDef[]> = {}
for (const n of NOTCHES) {
  ;(NOTCHES_BY_EDGE[n.edge] ??= []).push(n)
}

export const PAIRINGS: PairingDef[] = [
  {
    id: 'shoulder',
    title: '肩缝 · 前肩 ↔ 后肩',
    a: 'F.shoulder',
    b: 'B.shoulder',
    reverse: false,
    hint: '同向缝合：两条边都从颈点端走向肩点端，缺口直接按同一端量距比较。',
  },
  {
    id: 'side',
    title: '侧缝 · 前侧 ↔ 后侧（反向）',
    a: 'F.side',
    b: 'B.side',
    reverse: true,
    hint: '后片侧缝以反方向纳入对照：A 的腋点端对应 B 的腋点端（即 B 定义方向的终点）。缺口距离要先翻转到同一配对端再比较，第一处错位会在前后两片上同时标出。',
  },
  {
    id: 'armholeFront',
    title: '前袖窿 ↔ 袖山前半',
    a: 'F.armhole',
    b: 'S.capFront',
    reverse: false,
    reserve: {
      longer: 'b',
      min: 0.6,
      max: 2.0,
      note: '袖山弧本应比袖窿多一截，用于装袖时的吃势/收褶',
    },
    hint: '袖山前半通常略长于前袖窿，多出的长度在允许吃势范围内属于预留，超范围才报问题。',
  },
  {
    id: 'armholeBack',
    title: '后袖窿 ↔ 袖山后半',
    a: 'B.armhole',
    b: 'S.capBack',
    reverse: false,
    reserve: {
      longer: 'b',
      min: 0.6,
      max: 2.2,
      note: '袖山后半预留吃势，与前半合计构成整圈袖山吃量',
    },
    hint: '后袖窿弧与袖山后半对照；袖山一侧多出的长度即收褶/吃势预留。',
  },
]

export const PAIRING_MAP: Record<string, PairingDef> = Object.fromEntries(PAIRINGS.map((p) => [p.id, p]))

/** 三个本地练习场景的说明 */
export const EXERCISES = [
  {
    id: 'sew' as const,
    index: 1,
    name: '能直接缝',
    pairingId: 'shoulder',
    focusKey: null as string | null,
    desc: '肩缝两端、长度差与两个对刀缺口全部落在公差内，三个号型叠看都能接上。',
    task: '载入后选「肩缝」，切换基础/L/XL 号型查看检查结果；再拖动任意定位点观察长度与缺口读数变化。',
  },
  {
    id: 'gather' as const,
    index: 2,
    name: '收褶在范围内',
    pairingId: 'armholeFront',
    focusKey: null as string | null,
    desc: '袖山前半比前袖窿长出约 1cm 多，属于装袖吃势预留，在允许区间内判为「预留收褶」而非超差。',
    task: '选「前袖窿 ↔ 袖山前半」查看预留量与允许区间；可用面板里的快捷按钮把上限调低，观察何时转为超限报警。',
  },
  {
    id: 'notch' as const,
    index: 3,
    name: '缺口错位',
    pairingId: 'side',
    focusKey: 'side_waist',
    desc: '反向侧缝上，前片腰位对刀被放偏约 1.8cm；对照按反向端量翻转后，第一处对不齐在前后两片上同时定位。',
    task: '载入后自动定位第一处错位：红色脉冲标记同时出现在前片与后片的腰位缺口，对照图中红色连线给出差值。',
  },
]
