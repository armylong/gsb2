import type { ClosureDef, Conditions, Preset, StreetGraph } from './types'

/**
 * 两组虚拟街巷:
 *  - 北片: 榆树巷 / 石阶路 / 老槐树街 / 河沿街
 *  - 南片: 集市街 / 磨坊口 / 窄巷 / 花园北巷 / 凉亭路
 * 所有路段都用 edge id 区分; 同名街巷被拆成了多段 (例如榆树巷三段、河沿街三段).
 */
export const GRAPH: StreetGraph = {
  nodes: [
    { id: 'gate', name: '社区东门', x: 92, y: 14, landmark: true },
    { id: 'elm', name: '榆树巷口', x: 74, y: 20 },
    { id: 'plaza', name: '小广场', x: 56, y: 22, landmark: true },
    { id: 'hall', name: '活动中心', x: 34, y: 14, landmark: true },
    { id: 'bridge', name: '石桥', x: 14, y: 28, landmark: true },
    { id: 'stepTop', name: '台阶上口', x: 48, y: 38, steps: true },
    { id: 'stepBottom', name: '台阶下口', x: 34, y: 46, steps: true },
    { id: 'river', name: '河沿码头', x: 18, y: 54, landmark: true },
    { id: 'mill', name: '磨坊', x: 42, y: 64, landmark: true },
    { id: 'market', name: '集市口', x: 68, y: 46, landmark: true },
    { id: 'school', name: '老学校', x: 82, y: 58, landmark: true },
    { id: 'garden', name: '花园西门', x: 56, y: 74, landmark: true },
    { id: 'lane', name: '窄巷口', x: 30, y: 76 },
    { id: 'pavilion', name: '南区凉亭', x: 68, y: 86, landmark: true },
  ],
  edges: [
    { id: 'e-gate-elm', from: 'gate', to: 'elm', street: '榆树巷', lengthM: 110 },
    { id: 'e-elm-plaza', from: 'elm', to: 'plaza', street: '榆树巷', lengthM: 150 },
    { id: 'e-plaza-hall', from: 'plaza', to: 'hall', street: '榆树巷', lengthM: 140 },
    { id: 'e-elm-steptop', from: 'elm', to: 'stepTop', street: '石阶路', lengthM: 80, steps: true },
    { id: 'e-steptop-stepbottom', from: 'stepTop', to: 'stepBottom', street: '石阶路', lengthM: 60, steps: true },
    { id: 'e-stepbottom-river', from: 'stepBottom', to: 'river', street: '河沿街', lengthM: 100 },
    { id: 'e-plaza-steptop', from: 'plaza', to: 'stepTop', street: '小广场北路', lengthM: 70 },
    { id: 'e-hall-bridge', from: 'hall', to: 'bridge', street: '老槐树街', lengthM: 150 },
    { id: 'e-bridge-river', from: 'bridge', to: 'river', street: '河沿街', lengthM: 300 },
    { id: 'e-river-mill', from: 'river', to: 'mill', street: '河沿街', lengthM: 150 },
    { id: 'e-mill-market', from: 'mill', to: 'market', street: '磨坊口', lengthM: 170 },
    { id: 'e-mill-garden', from: 'mill', to: 'garden', street: '花园北巷', lengthM: 140 },
    { id: 'e-market-school', from: 'market', to: 'school', street: '集市街', lengthM: 170, oneway: 'forward' },
    { id: 'e-school-garden', from: 'school', to: 'garden', street: '学校后巷', lengthM: 110 },
    { id: 'e-school-pavilion', from: 'school', to: 'pavilion', street: '学校南街', lengthM: 150 },
    { id: 'e-garden-pavilion', from: 'garden', to: 'pavilion', street: '凉亭路', lengthM: 130 },
    { id: 'e-lane-mill', from: 'lane', to: 'mill', street: '窄巷', lengthM: 90 },
    { id: 'e-lane-garden', from: 'lane', to: 'garden', street: '窄巷南口', lengthM: 110 },
    { id: 'e-plaza-market', from: 'plaza', to: 'market', street: '集市街', lengthM: 130 },
  ],
}

export const CLOSURES: ClosureDef[] = [
  {
    id: 'c-river-mill',
    label: '河沿街下段施工',
    edgeId: 'e-river-mill',
    side: 'forward',
    note: '只封 河沿码头 → 磨坊 方向, 反向仍可通行',
  },
  {
    id: 'c-mill-garden',
    label: '花园北巷布展',
    edgeId: 'e-mill-garden',
    side: 'both',
    note: '磨坊 ↔ 花园西门 双向封闭',
  },
  {
    id: 'c-garden-pavilion',
    label: '凉亭路搭台',
    edgeId: 'e-garden-pavilion',
    side: 'both',
    note: '花园西门 ↔ 南区凉亭 双向封闭',
  },
  {
    id: 'c-school-pavilion',
    label: '学校南街送餐通道',
    edgeId: 'e-school-pavilion',
    side: 'forward',
    note: '只封 老学校 → 南区凉亭 方向, 反向仍可通行',
  },
]

export function emptyConditions(): Conditions {
  const closures: Record<string, boolean> = {}
  for (const c of CLOSURES) closures[c.id] = false
  return { avoidSteps: false, closures }
}

export function cloneConditions(conditions: Conditions): Conditions {
  return {
    avoidSteps: conditions.avoidSteps,
    closures: { ...conditions.closures },
  }
}

export const PRESETS: Preset[] = [
  {
    id: 'standard',
    title: '标准走查',
    description: '不额外限制, 看看默认最短路线。',
    start: 'gate',
    stops: ['hall', 'school', 'pavilion'],
    conditionsA: emptyConditions(),
  },
  {
    id: 'detour',
    title: '可绕行 · 避开台阶',
    description: '长者同行, 要求避开台阶, 同时花园北巷布展封闭, 路线会改走窄巷。',
    start: 'gate',
    stops: ['hall', 'river', 'pavilion'],
    conditionsA: {
      avoidSteps: true,
      closures: { 'c-river-mill': false, 'c-mill-garden': true, 'c-garden-pavilion': false, 'c-school-pavilion': false },
    },
  },
  {
    id: 'reverse-only',
    title: '只有反向可走',
    description:
      '河沿街下段只封了码头→磨坊方向。磨坊回码头可以走反向, 从码头去花园则必须绕开整条河沿街。',
    start: 'gate',
    stops: ['mill', 'river', 'garden'],
    conditionsA: {
      avoidSteps: false,
      closures: { 'c-river-mill': true, 'c-mill-garden': false, 'c-garden-pavilion': false, 'c-school-pavilion': false },
    },
  },
  {
    id: 'oneway',
    title: '单行绕行',
    description: '集市街只能集市口→老学校; 从老学校回集市口要绕学校后巷和窄巷。',
    start: 'gate',
    stops: ['school', 'market', 'pavilion'],
    conditionsA: emptyConditions(),
  },
  {
    id: 'blocked',
    title: '完全堵住',
    description: '凉亭路双向封闭, 学校南街又只封学校→凉亭方向, 南区凉亭没有入口。',
    start: 'gate',
    stops: ['hall', 'market', 'pavilion'],
    conditionsA: {
      avoidSteps: false,
      closures: {
        'c-river-mill': false,
        'c-mill-garden': false,
        'c-garden-pavilion': true,
        'c-school-pavilion': true,
      },
    },
  },
  {
    id: 'compare',
    title: '对比 · 常规 / 避台阶',
    description: '同一批必到站, 两套条件: A 走近路台阶, B 绕开台阶。',
    start: 'gate',
    stops: ['hall', 'river', 'pavilion'],
    conditionsA: emptyConditions(),
    compare: true,
    conditionsB: {
      avoidSteps: true,
      closures: { 'c-river-mill': false, 'c-mill-garden': false, 'c-garden-pavilion': false, 'c-school-pavilion': false },
    },
  },
]
