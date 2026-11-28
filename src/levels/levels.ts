import type { ColorDef, ColorId, LevelDef } from '../game/types';

export const PALETTE: Readonly<Record<ColorId, ColorDef>> = {
  red: { id: 'red', name: '朱红', hex: '#c9433d' },
  blue: { id: 'blue', name: '靛蓝', hex: '#33679e' },
  yellow: { id: 'yellow', name: '藤黄', hex: '#dda92f' },
  purple: { id: 'purple', name: '紫', hex: '#745096' },
  orange: { id: 'orange', name: '橙', hex: '#cc7036' },
  green: { id: 'green', name: '草绿', hex: '#4c8060' },
  brown: { id: 'brown', name: '赭', hex: '#7f5c38' },
  black: { id: 'black', name: '墨黑', hex: '#2c2c32' },
};

const color = (id: ColorId): ColorDef => PALETTE[id];

const noOverprint: LevelDef['overprint'] = {
  red: {},
  blue: {},
  yellow: {},
  purple: {},
  orange: {},
  green: {},
  brown: {},
  black: {},
};

/**
 * Level 1 · 双折
 *
 * A 6×6 sheet. Plate A sits inside the sheet; plate B hangs over the right
 * edge, so one of its holes always misses the paper.
 *
 * Intended solution:
 *   1. 折片甲 · 朱红 (no flip, mask r4c2)      → 3 cells
 *   2. 折片甲 · 靛蓝 (flipped, mask r3c3)      → 3 cells
 *   3. 折片乙 · 靛蓝                            → 3 cells
 *   total 9 cells = exactly the starting ink.
 */
const LEVEL_FOLD: LevelDef = {
  id: 'fold',
  name: '第一关 · 双折',
  subtitle: '翻面、挡墨与刚好用尽',
  brief:
    '折片甲的正面会碰到样图右上角的保留格；翻面后又会压过中央的红格。挡墨纸先挡再撤，颜色不会被后来的墨带走。',
  width: 6,
  height: 6,
  inkStart: 9,
  maskQuota: 2,
  colors: [color('red'), color('blue'), color('purple')],
  inks: ['red', 'blue'],
  overprint: {
    ...noOverprint,
    red: { red: 'red', blue: 'purple' },
    blue: { red: 'purple', blue: 'blue' },
    purple: { red: 'purple', blue: 'purple', purple: 'purple' },
  },
  plates: [
    {
      id: 'fold-a',
      name: '折片甲',
      size: 3,
      anchor: { row: 1, col: 1 },
      holes: [
        [0, 0],
        [0, 2],
        [1, 1],
        [2, 0],
      ],
      hint: '正面四孔 / 翻面后落点镜像',
    },
    {
      id: 'fold-b',
      name: '折片乙',
      size: 3,
      anchor: { row: 0, col: 4 },
      holes: [
        [0, 0],
        [1, 1],
        [2, 0],
        [2, 2],
      ],
      hint: '贴着纸右缘，有一孔落在纸外',
    },
  ],
  target: {
    goal: {
      // 折片甲 朱红 → 靛蓝（翻面后）：两格叠成紫
      '1,1': 'purple',
      '1,3': 'purple',
      // 第二遍时被挡墨纸按住，保留第一遍的朱红
      '2,2': 'red',
      // 翻面后新落到的一格，只有靛蓝
      '3,3': 'blue',
      // 折片乙 靛蓝；其中一孔落在纸外
      '0,4': 'blue',
      '1,5': 'blue',
      '2,4': 'blue',
    },
    keepClean: ['3,1'],
    note: '样图只约束有颜色的小点和标记为“空”的格；其余格不参与判定，但会消耗墨。',
  },
};

/**
 * Level 2 · 三叠
 *
 * Same 6×6 paper, three plates, three inks. One centre cell receives
 * red → yellow → blue and must end brown. The ring plate would also print
 * on r3c5, which the sample requires clean, so that cell needs a mask.
 */
const LEVEL_STACK: LevelDef = {
  id: 'stack',
  name: '第二关 · 三叠',
  subtitle: '三色叠印与挡墨配额',
  brief:
    '中央一格要连吃朱红、藤黄、靛蓝三层，最终成赭色。环片每印都会碰到样图右侧的保留格，记得先挡。',
  width: 6,
  height: 6,
  inkStart: 12,
  maskQuota: 2,
  colors: [
    color('red'),
    color('yellow'),
    color('blue'),
    color('orange'),
    color('green'),
    color('purple'),
    color('brown'),
  ],
  inks: ['red', 'yellow', 'blue'],
  overprint: {
    ...noOverprint,
    red: {
      red: 'red',
      yellow: 'orange',
      blue: 'purple',
      orange: 'orange',
      green: 'brown',
      purple: 'purple',
      brown: 'brown',
    },
    yellow: {
      red: 'orange',
      yellow: 'yellow',
      blue: 'green',
      orange: 'orange',
      green: 'green',
      purple: 'brown',
      brown: 'brown',
    },
    blue: {
      red: 'purple',
      yellow: 'green',
      blue: 'blue',
      orange: 'brown',
      green: 'green',
      purple: 'purple',
      brown: 'brown',
    },
    orange: { red: 'orange', yellow: 'orange', blue: 'brown', orange: 'orange', green: 'brown', purple: 'brown', brown: 'brown' },
    green: { red: 'brown', yellow: 'green', blue: 'green', orange: 'brown', green: 'green', purple: 'brown', brown: 'brown' },
    purple: { red: 'purple', yellow: 'brown', blue: 'purple', orange: 'brown', green: 'brown', purple: 'purple', brown: 'brown' },
    brown: { red: 'brown', yellow: 'brown', blue: 'brown', orange: 'brown', green: 'brown', purple: 'brown', brown: 'brown' },
  },
  plates: [
    {
      id: 'wedge',
      name: '楔片',
      size: 3,
      anchor: { row: 1, col: 1 },
      holes: [
        [0, 0],
        [0, 1],
        [1, 2],
        [2, 0],
        [2, 2],
      ],
      hint: '五孔，斜向落点',
    },
    {
      id: 'ring',
      name: '环片',
      size: 3,
      anchor: { row: 2, col: 2 },
      holes: [
        [0, 0],
        [0, 2],
        [1, 1],
        [2, 0],
        [2, 2],
      ],
      hint: '五孔，中心留白',
    },
    {
      id: 'chip',
      name: '小方片',
      size: 2,
      anchor: { row: 3, col: 3 },
      holes: [
        [0, 0],
        [0, 1],
        [1, 0],
      ],
      hint: '三孔小块',
    },
  ],
  target: {
    goal: {
      // 楔片 · 朱红
      '1,1': 'red',
      '1,2': 'red',
      '2,3': 'red',
      '3,1': 'red',
      // 环片 · 藤黄
      '2,2': 'yellow',
      '4,2': 'yellow',
      '4,4': 'yellow',
      // 小方片 · 靛蓝
      '3,4': 'blue',
      '4,3': 'blue',
      // 三层叠印：朱红 → 橙 → 赭
      '3,3': 'brown',
    },
    keepClean: ['2,4'],
    note: '橙、绿、紫、赭都可见于右侧叠色表，最终只看最后一色。',
  },
};

export const LEVELS: ReadonlyArray<LevelDef> = [LEVEL_FOLD, LEVEL_STACK];

export const getLevel = (id: string): LevelDef => {
  const level = LEVELS.find((item) => item.id === id);
  if (!level) throw new Error(`Unknown level: ${id}`);
  return level;
};

export const DEFAULT_LEVEL_ID = LEVEL_FOLD.id;
