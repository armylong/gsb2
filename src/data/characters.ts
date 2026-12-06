import type { CharacterDef, GroupDef } from '../types';

/**
 * 内置字与笔道数据（本地、无外部字体/接口依赖）。
 *
 * 坐标约定：100×100 格坐标，田字格外框为 (8,8)-(92,92)，中线 x=50 / y=50。
 * 每笔 nodes：首点=起点（落笔），末点=终点（抬笔），中间点=转折/弯点。
 * 笔道为教学示意数据，刻意把「容易把相邻两笔说反」的几对笔布置得相近/相交。
 */

export const GROUPS: GroupDef[] = [
  {
    id: 'cross',
    name: '横竖相交',
    hint: '横与竖在格心相交：相交的两笔谁先谁后，最容易被说反；反向起笔也在这一组练习。',
  },
  {
    id: 'parallel',
    name: '平行挨近',
    hint: '几条平行笔道挨得近、长短相近：手指一滑就可能认错笔，模糊笔道留给下一笔区分。',
  },
  {
    id: 'repeat',
    name: '左右重复构件',
    hint: '左右两个同形构件：两套解释对「构件先后」口径不同，收尾笔都必须等内部笔画完成。',
  },
];

const A = {
  id: 'A' as const,
  name: '解释甲 · 规范笔顺',
  shortName: '解释甲（规范）',
};

const B = {
  id: 'B' as const,
  name: '解释乙 · 课堂灵活口径',
  shortName: '解释乙（灵活）',
};

export const CHARACTERS: CharacterDef[] = [
  // ---------------------------------------------------------------- 横竖相交
  {
    id: 'shi',
    char: '十',
    pinyin: 'shí',
    groupId: 'cross',
    title: '十 · 一横一竖相交',
    focus: '横从左到右、竖从上到下；交叉处要分清是「同一笔反向」还是「跳到另一笔」。',
    strokes: [
      { id: 's1', index: 1, name: '横', kind: 'heng', nodes: [{ x: 20, y: 50 }, { x: 80, y: 50 }], labelAt: { x: 14, y: 44 } },
      { id: 's2', index: 2, name: '竖', kind: 'shu', nodes: [{ x: 50, y: 16 }, { x: 50, y: 84 }], labelAt: { x: 56, y: 12 } },
    ],
    confusionPairs: [['s1', 's2']],
    profiles: [
      {
        ...A,
        description: '通行规范：先横后竖。',
        before: [['s1', 's2']],
        swapRules: [],
        closing: [],
        orderText: '① 横（左→右） → ② 竖（上→下）',
        diffNote: '本字两套解释一致，用来熟悉「反向写」与「串笔」的识别。',
      },
      {
        ...B,
        description: '本字无争议，仍按先横后竖示范。',
        before: [['s1', 's2']],
        swapRules: [],
        closing: [],
        orderText: '① 横（左→右） → ② 竖（上→下）',
        diffNote: '与解释甲相同。',
      },
    ],
    samples: [
      {
        id: 'shi-reverse',
        title: '反向比划辨析（十）',
        tag: '反向书写',
        description: '第一笔沿横的位置从右往左倒着写；第二笔竖方向正确。用于观察「同笔反向」被单独标出。',
        steps: [
          { strokeId: 's1', dir: 'reverse', jitter: 0.8, note: '横但反方向' },
          { strokeId: 's2', dir: 'forward', jitter: 0.7 },
        ],
      },
    ],
  },
  {
    id: 'wang',
    char: '王',
    pinyin: 'wáng',
    groupId: 'cross',
    title: '王 · 中横与竖的先后',
    focus: '上横、中横、竖、下横（收尾）。中横与竖相交，两种讲法在这两笔上分歧；下横是收尾笔，绝不能提前。',
    strokes: [
      { id: 'w1', index: 1, name: '上横', kind: 'heng', nodes: [{ x: 30, y: 27 }, { x: 70, y: 27 }], labelAt: { x: 24, y: 21 } },
      { id: 'w2', index: 2, name: '中横', kind: 'heng', nodes: [{ x: 36, y: 50 }, { x: 64, y: 50 }], labelAt: { x: 30, y: 44 } },
      { id: 'w3', index: 3, name: '竖', kind: 'shu', nodes: [{ x: 50, y: 24 }, { x: 50, y: 80 }], labelAt: { x: 57, y: 19 } },
      { id: 'w4', index: 4, name: '下横·收尾', kind: 'heng', nodes: [{ x: 16, y: 78 }, { x: 84, y: 78 }], labelAt: { x: 11, y: 72 } },
    ],
    confusionPairs: [['w2', 'w3']],
    profiles: [
      {
        ...A,
        description: '规范笔顺：上横 → 中横 → 竖 → 下横。中横与竖的先后是本组要对比的焦点。',
        before: [
          ['w1', 'w2'],
          ['w2', 'w3'],
          ['w3', 'w4'],
        ],
        swapRules: [],
        closing: ['w4'],
        orderText: '① 上横 → ② 中横 → ③ 竖 → ④ 下横（收尾）',
        diffNote: '解释甲要求中横（②）先于竖（③）。',
      },
      {
        ...B,
        description: '课堂另一种讲法：写完上横后，中横与竖可以互换；但收尾下横必须等中横和竖都完成。',
        before: [
          ['w1', 'w2'],
          ['w1', 'w3'],
          ['w2', 'w4'],
          ['w3', 'w4'],
        ],
        swapRules: [{ id: 'wang-mid', label: '中横 ⇄ 竖（相交两笔可互换）', chains: [['w2'], ['w3']] }],
        closing: ['w4'],
        orderText: '① 上横 →（② 中横 ⇄ ③ 竖）→ ④ 下横（收尾，等两者都结束）',
        diffNote: '与甲的唯一差异：②中横 / ③竖允许换序；④收尾仍最后。',
      },
    ],
    samples: [
      {
        id: 'wang-early',
        title: '课堂示例：收尾过早（王）',
        tag: '收尾过早',
        description: '写完上横、中横后，直接把收尾的下横提前到第 3 笔，竖还没写。两套解释都会判「收尾过早」。',
        steps: [
          { strokeId: 'w1', jitter: 0.7 },
          { strokeId: 'w2', jitter: 0.7 },
          { strokeId: 'w4', jitter: 0.9, note: '收尾下横被提前' },
        ],
      },
      {
        id: 'wang-confuse',
        title: '反向与跳笔辨析（王）',
        tag: '跳笔 / 反向',
        description: '①上横正确；②本该写中横，却沿竖道画下去（跳到相交的另一笔）；③再把中横倒着写。',
        steps: [
          { strokeId: 'w1', jitter: 0.7 },
          { strokeId: 'w3', jitter: 0.9, note: '跳到第3笔竖' },
          { strokeId: 'w2', dir: 'reverse', jitter: 0.9, note: '中横反向' },
        ],
      },
    ],
  },

  // ---------------------------------------------------------------- 平行挨近
  {
    id: 'er',
    char: '二',
    pinyin: 'èr',
    groupId: 'parallel',
    title: '二 · 两横平行',
    focus: '上短下长、平行排布。练习贴线运笔与方向；两横长短不同，匹配时靠起止位置区分。',
    strokes: [
      { id: 'e1', index: 1, name: '上短横', kind: 'heng', nodes: [{ x: 34, y: 36 }, { x: 66, y: 36 }], labelAt: { x: 28, y: 30 } },
      { id: 'e2', index: 2, name: '下长横', kind: 'heng', nodes: [{ x: 20, y: 68 }, { x: 80, y: 68 }], labelAt: { x: 14, y: 62 } },
    ],
    profiles: [
      {
        ...A,
        description: '规范：从上到下，先短横后长横。',
        before: [['e1', 'e2']],
        swapRules: [],
        closing: [],
        orderText: '① 上短横（左→右） → ② 下长横（左→右）',
        diffNote: '两横位置、长度不同，按上→下示范。',
      },
      {
        ...B,
        description: '本字两横无争议，两种解释一致。',
        before: [['e1', 'e2']],
        swapRules: [],
        closing: [],
        orderText: '① 上短横 → ② 下长横',
        diffNote: '与解释甲相同。',
      },
    ],
    samples: [],
  },
  {
    id: 'mu',
    char: '目',
    pinyin: 'mù',
    groupId: 'parallel',
    title: '目 · 框内两横挨近',
    focus: '外框（左竖 + 横折）内有两条等长平行内横，距离近、形状同；一笔画在两横之间时先挂起，由下一笔区分。底横是收尾。',
    strokes: [
      { id: 'm1', index: 1, name: '左竖', kind: 'shu', nodes: [{ x: 24, y: 18 }, { x: 24, y: 82 }], labelAt: { x: 16, y: 12 } },
      {
        id: 'm2',
        index: 2,
        name: '横折',
        kind: 'hengzhe',
        nodes: [
          { x: 24, y: 18 },
          { x: 76, y: 18 },
          { x: 76, y: 82 },
        ],
        labelAt: { x: 32, y: 12 },
      },
      { id: 'm3', index: 3, name: '上内横', kind: 'heng', nodes: [{ x: 24, y: 42 }, { x: 76, y: 42 }], labelAt: { x: 16, y: 42 } },
      { id: 'm4', index: 4, name: '下内横', kind: 'heng', nodes: [{ x: 24, y: 60 }, { x: 76, y: 60 }], labelAt: { x: 16, y: 60 } },
      { id: 'm5', index: 5, name: '底横·收尾', kind: 'heng', nodes: [{ x: 24, y: 82 }, { x: 76, y: 82 }], labelAt: { x: 16, y: 88 } },
    ],
    confusionPairs: [['m3', 'm4']],
    profiles: [
      {
        ...A,
        description: '规范：左竖 → 横折 → 上内横 → 下内横 → 底横封口。',
        before: [
          ['m1', 'm2'],
          ['m2', 'm3'],
          ['m3', 'm4'],
          ['m4', 'm5'],
        ],
        swapRules: [],
        closing: ['m5'],
        orderText: '① 左竖 → ② 横折 → ③ 上内横 → ④ 下内横 → ⑤ 底横（收尾）',
        diffNote: '解释甲要求两条内横严格上先下后。',
      },
      {
        ...B,
        description: '课堂灵活口径：框体写完后，两条挨近的内横谁先写都可以；底横封口仍要等两条内横完成。',
        before: [
          ['m1', 'm2'],
          ['m2', 'm3'],
          ['m2', 'm4'],
          ['m3', 'm5'],
          ['m4', 'm5'],
        ],
        swapRules: [{ id: 'mu-inner', label: '上内横 ⇄ 下内横（平行挨近可互换）', chains: [['m3'], ['m4']] }],
        closing: ['m5'],
        orderText: '① 左竖 → ② 横折 →（③ 上内横 ⇄ ④ 下内横）→ ⑤ 底横（收尾）',
        diffNote: '与甲的差异：③/④两条平行内横允许换序；⑤封口不变。',
      },
    ],
    samples: [
      {
        id: 'mu-pending',
        title: '待判断笔道：两横之间（目）',
        tag: '待后续区分',
        description: '先写外框；第 3 笔轨迹落在两条内横正中、与两者都像，系统挂起为「待判断」；第 4 笔准确写下内横，据此把上一笔区分为上内横。',
        steps: [
          { strokeId: 'm1', jitter: 0.7 },
          { strokeId: 'm2', jitter: 0.7 },
          { strokeId: 'm3', blendWith: 'm4', blendT: 0.5, jitter: 0.5, note: '两横之间的模糊笔道' },
          { strokeId: 'm4', jitter: 0.7, note: '下内横，用来区分上一笔' },
        ],
      },
    ],
  },

  // ---------------------------------------------------------------- 左右重复构件
  {
    id: 'cong',
    char: '从',
    pinyin: 'cóng',
    groupId: 'repeat',
    title: '从 · 左右两个「人」',
    focus: '左「人」的捺在左部件中写作点，右「人」完整（撇+捺）。解释甲要求左构件先于右构件；解释乙允许两个构件互换，构件内仍先撇后点/捺。',
    strokes: [
      {
        id: 'c1',
        index: 1,
        name: '左撇',
        kind: 'pie',
        nodes: [
          { x: 38, y: 18 },
          { x: 30, y: 42 },
          { x: 20, y: 72 },
        ],
        labelAt: { x: 32, y: 12 },
      },
      { id: 'c2', index: 2, name: '左点（捺变点）', kind: 'dian', nodes: [{ x: 34, y: 30 }, { x: 42, y: 46 }], labelAt: { x: 28, y: 24 } },
      {
        id: 'c3',
        index: 3,
        name: '右撇',
        kind: 'pie',
        nodes: [
          { x: 70, y: 18 },
          { x: 62, y: 44 },
          { x: 50, y: 74 },
        ],
        labelAt: { x: 64, y: 12 },
      },
      {
        id: 'c4',
        index: 4,
        name: '右捺',
        kind: 'na',
        nodes: [
          { x: 66, y: 26 },
          { x: 72, y: 50 },
          { x: 84, y: 78 },
        ],
        labelAt: { x: 76, y: 23 },
      },
    ],
    profiles: [
      {
        ...A,
        description: '规范：先写左「人」（撇、点），再写右「人」（撇、捺）。',
        before: [
          ['c1', 'c2'],
          ['c2', 'c3'],
          ['c3', 'c4'],
        ],
        swapRules: [],
        closing: [],
        orderText: '① 左撇 → ② 左点 → ③ 右撇 → ④ 右捺',
        diffNote: '解释甲固定「先左后右」。',
      },
      {
        ...B,
        description: '课堂灵活口径：左右两个构件谁先写都行；每个构件内部仍先撇后点/捺。',
        before: [
          ['c1', 'c2'],
          ['c3', 'c4'],
        ],
        swapRules: [
          {
            id: 'cong-components',
            label: '左「人」构件 ⇄ 右「人」构件',
            chains: [
              ['c1', 'c2'],
              ['c3', 'c4'],
            ],
          },
        ],
        closing: [],
        orderText: '（① 左撇→② 左点） ⇄ （③ 右撇→④ 右捺）',
        diffNote: '与甲的差异：左右构件整体可互换；构件内顺序不变。',
      },
    ],
    samples: [
      {
        id: 'cong-swap',
        title: '课堂示例：笔序可交换（从）',
        tag: '笔序可交换',
        description: '整段按「右构件 → 左构件」比划：右撇、右捺、左撇、左点。切到解释甲会逐笔判乱序；切到解释乙整段重新核对，全部通过并标注互换。',
        steps: [
          { strokeId: 'c3', jitter: 0.8 },
          { strokeId: 'c4', jitter: 0.8 },
          { strokeId: 'c1', jitter: 0.8 },
          { strokeId: 'c2', jitter: 0.9 },
        ],
      },
    ],
  },
  {
    id: 'lin',
    char: '林',
    pinyin: 'lín',
    groupId: 'repeat',
    title: '林 · 左右两个「木」',
    focus: '两个「木」并排：横、竖、撇、点（左木的捺改点）/捺（右木）。同样对比「先左后右」与「构件可互换」两套口径。',
    strokes: [
      { id: 'l1', index: 1, name: '左横', kind: 'heng', nodes: [{ x: 16, y: 34 }, { x: 44, y: 34 }], labelAt: { x: 10, y: 29 } },
      { id: 'l2', index: 2, name: '左竖', kind: 'shu', nodes: [{ x: 30, y: 16 }, { x: 30, y: 84 }], labelAt: { x: 36, y: 11 } },
      {
        id: 'l3',
        index: 3,
        name: '左撇',
        kind: 'pie',
        nodes: [
          { x: 30, y: 36 },
          { x: 25, y: 54 },
          { x: 13, y: 78 },
        ],
        labelAt: { x: 23, y: 33 },
      },
      { id: 'l4', index: 4, name: '左点（捺变点）', kind: 'dian', nodes: [{ x: 31, y: 42 }, { x: 40, y: 56 }], labelAt: { x: 43, y: 42 } },
      { id: 'r1', index: 5, name: '右横', kind: 'heng', nodes: [{ x: 56, y: 34 }, { x: 84, y: 34 }], labelAt: { x: 50, y: 29 } },
      { id: 'r2', index: 6, name: '右竖', kind: 'shu', nodes: [{ x: 70, y: 16 }, { x: 70, y: 86 }], labelAt: { x: 76, y: 11 } },
      {
        id: 'r3',
        index: 7,
        name: '右撇',
        kind: 'pie',
        nodes: [
          { x: 70, y: 36 },
          { x: 64, y: 54 },
          { x: 52, y: 78 },
        ],
        labelAt: { x: 63, y: 33 },
      },
      {
        id: 'r4',
        index: 8,
        name: '右捺',
        kind: 'na',
        nodes: [
          { x: 70, y: 38 },
          { x: 76, y: 56 },
          { x: 88, y: 80 },
        ],
        labelAt: { x: 79, y: 42 },
      },
    ],
    profiles: [
      {
        ...A,
        description: '规范：左木四笔完成后，再写右木四笔。',
        before: [
          ['l1', 'l2'],
          ['l2', 'l3'],
          ['l3', 'l4'],
          ['l4', 'r1'],
          ['r1', 'r2'],
          ['r2', 'r3'],
          ['r3', 'r4'],
        ],
        swapRules: [],
        closing: [],
        orderText: '左木：①横→②竖→③撇→④点；右木：⑤横→⑥竖→⑦撇→⑧捺',
        diffNote: '解释甲固定先左构件后右构件。',
      },
      {
        ...B,
        description: '课堂灵活口径：左右两个「木」构件可互换；每个木内部仍按横→竖→撇→点/捺。',
        before: [
          ['l1', 'l2'],
          ['l2', 'l3'],
          ['l3', 'l4'],
          ['r1', 'r2'],
          ['r2', 'r3'],
          ['r3', 'r4'],
        ],
        swapRules: [
          {
            id: 'lin-components',
            label: '左「木」构件 ⇄ 右「木」构件',
            chains: [
              ['l1', 'l2', 'l3', 'l4'],
              ['r1', 'r2', 'r3', 'r4'],
            ],
          },
        ],
        closing: [],
        orderText: '（左木 ①→②→③→④） ⇄ （右木 ⑤→⑥→⑦→⑧）',
        diffNote: '与甲的差异：左右构件整体可互换，构件内顺序不变。',
      },
    ],
    samples: [
      {
        id: 'lin-swap',
        title: '左右构件互换（林）',
        tag: '构件互换',
        description: '先写右木四笔、再写左木四笔；解释甲判乱序，解释乙整段通过。',
        steps: [
          { strokeId: 'r1', jitter: 0.8 },
          { strokeId: 'r2', jitter: 0.8 },
          { strokeId: 'r3', jitter: 0.9 },
          { strokeId: 'r4', jitter: 0.9 },
          { strokeId: 'l1', jitter: 0.8 },
          { strokeId: 'l2', jitter: 0.8 },
          { strokeId: 'l3', jitter: 0.9 },
          { strokeId: 'l4', jitter: 0.9 },
        ],
      },
    ],
  },
];

export const CHAR_MAP: Record<string, CharacterDef> = Object.fromEntries(
  CHARACTERS.map((c) => [c.id, c]),
);

export function getCharacter(id: string): CharacterDef {
  return CHAR_MAP[id] ?? CHARACTERS[0];
}

/** 导出课堂示例包：恰好覆盖「收尾过早」与「笔序可交换」两个规定示例 */
export const CLASSROOM_PACK: Array<{ charId: string; sampleId: string }> = [
  { charId: 'wang', sampleId: 'wang-early' },
  { charId: 'cong', sampleId: 'cong-swap' },
];
