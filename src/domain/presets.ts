// 三个可当场演示的内置案例：无解、唯一摆法、至少两种摆法。
// 所有目标图都用“显示方向字符串行”书写（# = 该图格有影子），
// 坐标约定见 types.ts / views.ts；每个案例都带一份开场试摆的积木台。
import { gridFromRows, type Heights, type Targets } from './types'

export type PresetTag = 'unsat' | 'unique' | 'multiple'

export interface Preset {
  id: string
  tag: PresetTag
  name: string
  headline: string
  story: string
  /** 教师演示时的引导步骤 */
  script: string[]
  targets: Targets
  /** 载入案例时积木台上的开场试摆（学生可以继续挪） */
  seedHeights: Heights
}

function t(front: string[], side: string[], top: string[]): Targets {
  return { front: gridFromRows(front), side: gridFromRows(side), top: gridFromRows(top) }
}

// 多解案例：x=0,1 与 z=1,2 围成 2x2，四块高度呈棋盘；
// 正视图两列最高都是 2，右侧视图两列最高也都是 2，顶视四块都在。
// 满足条件的摆法共 7 种（高点标记须每行每列至少一个），
// 其中对角两种 (2,1,1,2) 与 (1,2,2,1) 四块高度全互换，选作 A/B 对比。
const multiTargets = t(
  [
    '....', // r0 = y3
    '....', // r1 = y2
    '##..', // r2 = y1：x0,x1 有影
    '##..', // r3 = y0：x0,x1 有影
  ],
  [
    '....',
    '....',
    '.##.', // r2=y1：显示列 c1=z2、c2=z1
    '.##.', // r3=y0
  ],
  [
    '....', // r0 = z0（后）
    '##..', // r1 = z1：x0,x1
    '##..', // r2 = z2：x0,x1
    '....', // r3 = z3（前）
  ],
)

const multiSeed: Heights = [
  [0, 2, 1, 0], // x=0：(z1)=2, (z2)=1
  [0, 1, 2, 0], // x=1：(z1)=1, (z2)=2
  [0, 0, 0, 0],
  [0, 0, 0, 0],
]

// 唯一案例：同样的 2x2  footprint，但 z=1 一排两根都叠到 3 层，
// z=2 一排两根都只有 1 层；空层上限把四个格子全部锁死，只有一种摆法。
const uniqueTargets = t(
  [
    '....', // y3 空
    '##..', // y2：x0,x1 到第3层
    '##..', // y1
    '##..', // y0
  ],
  [
    '....',
    '..#.', // y2：只有 c2=z1（高3的一排）
    '..#.', // y1
    '.##.', // y0：c1=z2(高1) 与 c2=z1(高3)
  ],
  [
    '....',
    '##..',
    '##..',
    '....',
  ],
)

const uniqueSeed: Heights = [
  [0, 3, 1, 0],
  [0, 3, 1, 0],
  [0, 0, 0, 0],
  [0, 0, 0, 0],
]

// 无解案例：在唯一案例的目标上，顶视 z=1 行多出 (x=2,z=1) 一格，
// 但正视图 x=2 整列（含地面层）全空 —— 顶视要它存在、正视说这列地面没有积木。
// 开场试摆正好把这块“问题积木”放在台面上，对比图里正视图底行立刻多出一格。
const unsatTargets = t(
  [
    '....',
    '##..',
    '##..',
    '##..', // 注意第 3 列(x=2)底行是空的
  ],
  [
    '....',
    '..#.',
    '..#.',
    '.##.',
  ],
  [
    '....',
    '###.', // z=1：x0,x1 之外多出 x2 这一格（冲突源）
    '##..',
    '....',
  ],
)

const unsatSeed: Heights = [
  [0, 3, 1, 0],
  [0, 3, 1, 0],
  [0, 1, 0, 0], // 学生为了顶视多出的格子，在 (x=2,z=1) 放了 1 块
  [0, 0, 0, 0],
]

export const PRESETS: Preset[] = [
  {
    id: 'unsat-demo',
    tag: 'unsat',
    name: '案例一 · 互相打架的影子',
    headline: '无解：顶视多一格，正视那列地面却是空的',
    story:
      '这组目标影子来自一次“挪格子”练习：顶视图在靠后的一行多出一格，学生顺手在台面上放了一块；' +
      '可正视图里这一列连最底层都没有影子。三张完整目标不可能同时满足。',
    script: [
      '先看三张对比图：正视图底行第 3 列是橙色“多出”，其余基本吻合。',
      '点“检查三张目标影子”，页面判定无解，并给出两条可定位证据。',
      '点证据里的格号或红圈：顶视多出来的格与正视底行空格被同时高亮，3D 里描出整条投影线。',
      '把台面上 (x=2,z=1) 那块拿走再看：正视多出消失，但顶视变成蓝色“少了”——矛盾仍在目标本身。',
    ],
    targets: unsatTargets,
    seedHeights: unsatSeed,
  },
  {
    id: 'unique-demo',
    tag: 'unique',
    name: '案例二 · 唯一摆法',
    headline: '唯一：空层上限把每根柱子都锁死',
    story:
      '2×2 的 footprint 上，后排两根都要叠到第 3 层，前排两根都只有 1 层；' +
      '侧视图的空层把前排高度压到 1，正视图的第 4 层空行把所有柱子压到 3。',
    script: [
      '载入后台面就是唯一解，三张对比图全绿（吻合）。',
      '点“检查”：判定只有一种摆法；点“查看唯一摆法”可在立体预览中核对。',
      '试着把前排某根从 1 块加到 2 块：侧视图对应列立刻出现橙色多出。',
      '把后排某根从 3 块减到 2 块：正/侧视图第 3 层同时变蓝“少了”。',
    ],
    targets: uniqueTargets,
    seedHeights: uniqueSeed,
  },
  {
    id: 'multi-demo',
    tag: 'multiple',
    name: '案例三 · 多解（对角互换）',
    headline: '多解：同样三张影子，棋盘高低可以互换（共 7 种摆法）',
    story:
      '四个台位围成 2×2，每列的最高高度都被三视图钉死为 2，但哪两根叠到 2 可以互换；' +
      '求解器枚举全部 7 种摆法，并挑出差异最大的两种对角方案供课堂切换。',
    script: [
      '载入后台面是方案 A 的棋盘摆法，三视图与目标逐格一致。',
      '点“检查”：判定至少两种；在结果面板切换“方案 A / 方案 B”。',
      '紫色菱形标出两种对角方案不同的四个台位（高低完全互换）；切换时三张视图始终全绿。',
      '点“把方案载入我的台面”，再亲手挪一两格，观察对比图如何立刻出现多出/少了。',
    ],
    targets: multiTargets,
    seedHeights: multiSeed,
  },
]

export function getPreset(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id)
}
