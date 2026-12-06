import type {
  Config,
  ExteriorId,
  OpeningDef,
  OpeningState,
  PlanNode,
  Scenario,
} from './types'

export const EXTERIOR_IDS: ExteriorId[] = ['OW', 'OE', 'OS']

export const NODES: Record<string, PlanNode> = {
  OW: {
    id: 'OW',
    name: '西侧室外',
    short: '西外',
    kind: 'outside',
    cx: 66,
    cy: 350,
    r: 34,
    tone: '#2a78d6',
  },
  OE: {
    id: 'OE',
    name: '东侧室外',
    short: '东外',
    kind: 'outside',
    cx: 934,
    cy: 350,
    r: 34,
    tone: '#eb6834',
  },
  OS: {
    id: 'OS',
    name: '南侧室外',
    short: '南外',
    kind: 'outside',
    cx: 500,
    cy: 692,
    r: 30,
    tone: '#1baf7a',
  },
  A: {
    id: 'A',
    name: '西教室',
    short: '西教室',
    kind: 'room',
    rect: { x: 160, y: 200, w: 160, h: 300 },
    tone: '#2a78d6',
  },
  C: {
    id: 'C',
    name: '中央走廊',
    short: '走廊',
    kind: 'corridor',
    rect: { x: 320, y: 260, w: 360, h: 180 },
    tone: '#6b6a64',
  },
  B: {
    id: 'B',
    name: '东教室',
    short: '东教室',
    kind: 'room',
    rect: { x: 680, y: 200, w: 160, h: 300 },
    tone: '#1baf7a',
  },
  L: {
    id: 'L',
    name: '北实验室',
    short: '实验室',
    kind: 'room',
    rect: { x: 320, y: 140, w: 360, h: 120 },
    tone: '#6250d6',
  },
  M: {
    id: 'M',
    name: '南储物间',
    short: '储物间',
    kind: 'room',
    rect: { x: 320, y: 440, w: 360, h: 120 },
    tone: '#eda100',
  },
}

export const INTERIOR_IDS = ['A', 'B', 'C', 'L', 'M'] as const
export const OUTSIDE_IDS = ['OW', 'OE', 'OS'] as const

export const OPENINGS: OpeningDef[] = [
  {
    id: 'W1',
    name: '西窗 · 上',
    short: '西窗上',
    kind: 'window',
    from: 'OW',
    to: 'A',
    pts: [
      [98, 335],
      [180, 287],
    ],
    gate: [160, 299],
    hasFan: true,
    labelAt: [204, 280],
    anchor: 'start',
    fanAt: [112, 327],
  },
  {
    id: 'W2',
    name: '西窗 · 下',
    short: '西窗下',
    kind: 'window',
    from: 'OW',
    to: 'A',
    pts: [
      [98, 365],
      [180, 413],
    ],
    gate: [160, 401],
    hasFan: true,
    labelAt: [204, 420],
    anchor: 'start',
    fanAt: [112, 372],
  },
  {
    id: 'W3',
    name: '东窗',
    short: '东窗',
    kind: 'window',
    from: 'OE',
    to: 'B',
    pts: [
      [900, 350],
      [800, 350],
    ],
    gate: [840, 350],
    hasFan: true,
    labelAt: [862, 306],
    anchor: 'middle',
    fanAt: [872, 350],
  },
  {
    id: 'W4',
    name: '南窗',
    short: '南窗',
    kind: 'window',
    from: 'OS',
    to: 'M',
    pts: [
      [500, 660],
      [500, 508],
    ],
    gate: [500, 560],
    hasFan: true,
    labelAt: [516, 616],
    anchor: 'start',
    fanAt: [476, 628],
  },
  {
    id: 'D1',
    name: '西门 · 西教室↔走廊',
    short: '西门',
    kind: 'door',
    from: 'A',
    to: 'C',
    pts: [
      [298, 350],
      [342, 350],
    ],
    gate: [320, 350],
    hasFan: false,
    labelAt: [290, 326],
    anchor: 'end',
  },
  {
    id: 'D2',
    name: '东门 · 走廊↔东教室',
    short: '东门',
    kind: 'door',
    from: 'C',
    to: 'B',
    pts: [
      [658, 350],
      [702, 350],
    ],
    gate: [680, 350],
    hasFan: false,
    labelAt: [712, 326],
    anchor: 'start',
  },
  {
    id: 'D3',
    name: '北门 · 走廊↔实验室',
    short: '北门',
    kind: 'door',
    from: 'C',
    to: 'L',
    pts: [
      [500, 280],
      [500, 240],
    ],
    gate: [500, 260],
    hasFan: false,
    labelAt: [520, 236],
    anchor: 'start',
  },
  {
    id: 'D4',
    name: '南门 · 走廊↔储物间',
    short: '南门',
    kind: 'door',
    from: 'C',
    to: 'M',
    pts: [
      [500, 420],
      [500, 460],
    ],
    gate: [500, 440],
    hasFan: false,
    labelAt: [516, 459],
    anchor: 'start',
  },
]

export const OPENING_MAP: Record<string, OpeningDef> = Object.fromEntries(
  OPENINGS.map((o) => [o.id, o]),
)

export const NODE_NAMES: Record<string, string> = Object.fromEntries(
  Object.values(NODES).map((n) => [n.id, n.name]),
)

export function openState(size: number, fanOn = false, fanDir: 1 | -1 = 1): OpeningState {
  return { open: true, size, fanOn, fanDir }
}

export function closedState(size: number): OpeningState {
  return { open: false, size, fanOn: false, fanDir: 1 }
}

export function makeConfig(outside: Record<ExteriorId, number>, overrides: Partial<Record<string, OpeningState>> = {}): Config {
  const openings: Record<string, OpeningState> = {}
  for (const def of OPENINGS) {
    openings[def.id] =
      overrides[def.id] ?? openState(def.kind === 'door' ? 100 : 60)
  }
  return { outside: { ...outside }, openings }
}

export function cloneConfig(config: Config): Config {
  const openings: Record<string, OpeningState> = {}
  for (const def of OPENINGS) {
    const s = config.openings[def.id]
    openings[def.id] = { ...s }
  }
  return { outside: { ...config.outside }, openings }
}

const BASE = makeConfig({ OW: 12, OE: 12, OS: 12 })

export const SCENARIOS: Scenario[] = [
  {
    id: 'quiet',
    index: '①',
    name: '等压安静基准',
    tagline: '四扇窗同压、无风机',
    description:
      '西、东、南三侧外侧压力都设为 +12 Pa，全部门窗打开、风机全关。整栋示意建筑内部压力与外侧相同，所有连线都没有可确认的流向。',
    config: cloneConfig(BASE),
    watch: '点开任意房间，应显示「安静 · 送入 0.0 / 排出 0.0」。',
  },
  {
    id: 'through',
    index: '②',
    name: '左右贯通',
    tagline: '西高压 → 东低压',
    description:
      '西外 +26 Pa、东外 −10 Pa、南外 0 Pa。空气从西窗进入西教室，穿过西门与走廊、东门与东教室，最后从东窗排到东侧室外。',
    config: makeConfig({ OW: 26, OE: -10, OS: 0 }),
    watch: '每一段的箭头方向应连成一条：西外 → 西教室 → 走廊 → 东教室 → 东外。',
  },
  {
    id: 'compare',
    index: '③',
    name: '两窗等压对照',
    tagline: '先同压，再改东侧',
    description:
      '三侧外侧先统一为 +18 Pa，全部门窗打开、风机全关，两侧窗处于相同外侧压力，画面安静。随后只把东外压力改成 −6 Pa，对照出入变化。',
    config: makeConfig({ OW: 18, OE: 18, OS: 18 }),
    step: {
      label: '改东侧外侧压力为 −6 Pa',
      hint: '只改东侧一个条件；西窗、东窗和它们所在房间的结果会同时出现在对照表里。',
      apply: (config) => {
        const next = cloneConfig(config)
        next.outside.OE = -6
        return next
      },
    },
    watch: '冻结后执行「改东侧」，西侧两窗仍接近安静，东窗与东教室出现明确流向。',
  },
  {
    id: 'reroute',
    index: '④',
    name: '关门改道',
    tagline: '东门关上，路径改向南',
    description:
      '左右贯通的布置：西外 +24 Pa、东外 −24 Pa。原始布置里气流由西向东。执行操作后关闭东门，东教室只剩一扇窗，气流改从走廊经南门进入储物间、由南窗排出。',
    config: makeConfig({ OW: 24, OE: -24, OS: 0 }),
    step: {
      label: '关闭东门（走廊↔东教室）',
      hint: '门一关，原来往东的路径被截断；橙色虚线会标出变化一路传到的房间。',
      apply: (config) => {
        const next = cloneConfig(config)
        next.openings.D2.open = false
        return next
      },
    },
    watch: '东教室转为安静/无流；走廊与储物间接替成为新的排出路径。',
  },
  {
    id: 'fan',
    index: '⑤',
    name: '反转送风',
    tagline: '东窗风机由送风改排风',
    description:
      '左西外 +20 Pa，东外 +2 Pa。东窗装了一台向室内送风的风机。执行操作后反转这台风机，使它改为向室外排风，比较前后流向的变化与传播范围。',
    config: makeConfig({ OW: 20, OE: 2, OS: 0 }, { W3: openState(60, true, 1) }),
    step: {
      label: '反转东窗风机（送风 → 排风）',
      hint: '只动一个风机方向，观察走廊、西教室和储物间是否被带动。',
      apply: (config) => {
        const next = cloneConfig(config)
        next.openings.W3.fanDir = -1
        return next
      },
    },
    watch: '对照表里东窗流量符号翻转；橙色传播标记会越过东门进入走廊。',
  },
  {
    id: 'cancel',
    index: '⑥',
    name: '相互抵消',
    tagline: '两扇西窗一送一排',
    description:
      '初始仍是全安静布置。执行操作后关闭西门，并同时打开两扇西窗的风扇：上窗向室内送风、下窗向室外排风，两台风头相同。房间送入与排出相等，但与外侧的净交换为零。',
    config: cloneConfig(BASE),
    step: {
      label: '关西门 + 两窗反向对吹',
      hint: '两个方向各走各的，房间层面没有净换气；这不是「安静」，而是「进出抵消」。',
      apply: (config) => {
        const next = cloneConfig(config)
        next.openings.D1.open = false
        next.openings.W1.fanOn = true
        next.openings.W1.fanDir = 1
        next.openings.W2.fanOn = true
        next.openings.W2.fanDir = -1
        next.openings.W1.size = 60
        next.openings.W2.size = 60
        return next
      },
    },
    watch: '西教室显示「进出抵消」：送入与排出都非零，但外部净交换约为 0。',
  },
  {
    id: 'seal',
    index: '⑦',
    name: '封住西教室',
    tagline: '所有出入口关闭',
    description:
      '左右贯通布置。执行操作后把西教室的两扇窗和西门全部关闭，使西教室成为没有可确认流向的封闭房间；其他房间仍可点开继续查。',
    config: makeConfig({ OW: 24, OE: -24, OS: 0 }),
    step: {
      label: '关闭西窗上、西窗下、西门',
      hint: '房间被完全封住时，流向标记变成斜线阴影与「无确认流向」。',
      apply: (config) => {
        const next = cloneConfig(config)
        next.openings.W1.open = false
        next.openings.W2.open = false
        next.openings.D1.open = false
        return next
      },
    },
    watch: '西教室无进出；走廊气流改由南侧进入后从东窗离开东教室。',
  },
  {
    id: 'east-off',
    index: '⑧',
    name: '东教室断外',
    tagline: '关闭东窗，保留东门',
    description:
      '左右贯通布置。执行操作后只关闭东窗，东教室不再直接接外，但仍然连着走廊。它没有可确认的外侧交换方向，其余房间继续可查。',
    config: makeConfig({ OW: 24, OE: -24, OS: 0 }),
    step: {
      label: '关闭东窗（东教室↔东外）',
      hint: '东教室仍有门，但与外侧断开；南侧改成为新的排出口。',
      apply: (config) => {
        const next = cloneConfig(config)
        next.openings.W3.open = false
        return next
      },
    },
    watch: '东教室标为「无外侧开口」；传播标记出现在走廊、储物间与南窗。',
  },
  {
    id: 'region-off',
    index: '⑨',
    name: '东南翼断外',
    tagline: '整片区域接不到外侧',
    description:
      '左右贯通布置。执行操作后关闭西门、东窗与南窗，使走廊、东教室、储物间和实验室连成一片、却与三个外侧节点全部断开。西教室只剩两扇西窗接外，压力与西外相同，转为安静。',
    config: makeConfig({ OW: 24, OE: -24, OS: 0 }),
    step: {
      label: '关闭西门、东窗、南窗',
      hint: '这一整片房间没有任何一条通往室外的开口；组内连线不再给出可确认的流向。',
      apply: (config) => {
        const next = cloneConfig(config)
        next.openings.D1.open = false
        next.openings.W3.open = false
        next.openings.W4.open = false
        return next
      },
    },
    watch: '东教室、走廊、储物间、实验室全部显示「与外侧断开」；西教室转为安静。其他房间的明细仍可逐个点开。',
  },
  {
    id: 'open-door',
    index: '⑩',
    name: '打开走廊门',
    tagline: '把封着的西门接回走廊',
    description:
      '初始时西门关闭：西外 +24 Pa，西教室两扇窗同压、无净流；走廊一侧由南窗进、东窗出。执行操作后打开西门，西教室重新接到走廊，气流方向和受影响的房间随之改变。',
    config: makeConfig({ OW: 24, OE: -24, OS: 0 }, { D1: closedState(100) }),
    step: {
      label: '打开西门（西教室↔走廊）',
      hint: '只开一扇门：观察西教室从安静转为有流向，以及走廊、东教室、储物间的连带变化。',
      apply: (config) => {
        const next = cloneConfig(config)
        next.openings.D1.open = true
        return next
      },
    },
    watch: '西教室从「安静」变为「有明确流向」；橙色传播标记沿走廊向东、向南延伸。',
  },
]

export const INITIAL_SCENARIO = SCENARIOS[0]

export const FAN_HEAD = 18
export const FLOW_THRESHOLD = 0.5
export const CONDUCTANCE: Record<string, number> = { window: 1.15, door: 2.2 }

export function isExterior(id: string): boolean {
  return id === 'OW' || id === 'OE' || id === 'OS'
}
