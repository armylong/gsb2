import type { ColorKey, ColorRule, PaletteColor, RuleId } from '../types'

export const PALETTE: Record<ColorKey, PaletteColor> = {
  white: { key: 'white', name: '白布', hex: '#f8f6ef', pigments: [] },
  yellow: { key: 'yellow', name: '黄', hex: '#f4c430', pigments: ['Y'] },
  red: { key: 'red', name: '红', hex: '#d4483b', pigments: ['R'] },
  blue: { key: 'blue', name: '蓝', hex: '#2f6db3', pigments: ['B'] },
  orange: { key: 'orange', name: '橙', hex: '#e8893a', pigments: ['R', 'Y'] },
  green: { key: 'green', name: '绿', hex: '#3f9d5b', pigments: ['Y', 'B'] },
  purple: { key: 'purple', name: '紫', hex: '#7c5295', pigments: ['R', 'B'] },
  indigo: { key: 'indigo', name: '靛', hex: '#2d3a66', pigments: ['R', 'Y', 'B'] },
}

export const COLOR_ORDER: ColorKey[] = [
  'white',
  'yellow',
  'red',
  'blue',
  'orange',
  'green',
  'purple',
  'indigo',
]

export function colorName(k: ColorKey): string {
  return PALETTE[k].name
}

function unionMix(a: ColorKey, b: ColorKey): ColorKey {
  const set = new Set([...PALETTE[a].pigments, ...PALETTE[b].pigments])
  const key = (['R', 'Y', 'B'] as const).filter((p) => set.has(p)).join('')
  const table: Record<string, ColorKey> = {
    '': 'white',
    R: 'red',
    Y: 'yellow',
    B: 'blue',
    RY: 'orange',
    YB: 'green',
    RB: 'purple',
    RYB: 'indigo',
  }
  return table[key]
}

/**
 * 方案二「顺序套色」课堂查表：不对称，入缸前色与染料顺序不同，结果可能不同。
 * 行 = 入缸前色，列 = 当次染料。教学口径：罩染偏染料色、留一点底色倾向。
 */
const GLAZE_TABLE: Record<ColorKey, Partial<Record<ColorKey, ColorKey>>> = {
  white: {
    white: 'white', yellow: 'yellow', red: 'red', blue: 'blue',
    orange: 'orange', green: 'green', purple: 'purple', indigo: 'indigo',
  },
  yellow: {
    white: 'yellow', yellow: 'yellow', red: 'orange', blue: 'green',
    orange: 'orange', green: 'green', purple: 'indigo', indigo: 'indigo',
  },
  red: {
    white: 'red', yellow: 'red', red: 'red', blue: 'purple',
    orange: 'red', green: 'indigo', purple: 'purple', indigo: 'indigo',
  },
  blue: {
    white: 'blue', yellow: 'blue', red: 'purple', blue: 'blue',
    orange: 'indigo', green: 'blue', purple: 'indigo', indigo: 'indigo',
  },
  orange: {
    white: 'orange', yellow: 'orange', red: 'orange', blue: 'indigo',
    orange: 'orange', green: 'indigo', purple: 'indigo', indigo: 'indigo',
  },
  green: {
    white: 'green', yellow: 'green', red: 'indigo', blue: 'green',
    orange: 'indigo', green: 'green', purple: 'indigo', indigo: 'indigo',
  },
  purple: {
    white: 'purple', yellow: 'indigo', red: 'purple', blue: 'purple',
    orange: 'indigo', green: 'indigo', purple: 'purple', indigo: 'indigo',
  },
  indigo: {
    white: 'indigo', yellow: 'indigo', red: 'indigo', blue: 'indigo',
    orange: 'indigo', green: 'indigo', purple: 'indigo', indigo: 'indigo',
  },
}

export const RULES: Record<RuleId, ColorRule> = {
  subtractive: {
    id: 'subtractive',
    name: '减法套色（颜料三原色）',
    short: '取两种颜色的颜料成分并集',
    description:
      '把每种染料看成红(R)、黄(Y)、蓝(B)三种颜料的组合，两次染色取成分并集：黄+蓝→绿，红+黄→橙，红+蓝→紫，三色齐备→靛。并集与顺序无关，所以连着两次入缸和直接用第二种染料，结果可能不同——区别来自第一次留下的颜料成分（如 黄→蓝 得绿，而白布直接入蓝缸只得蓝）。',
    mix: unionMix,
  },
  glaze: {
    id: 'glaze',
    name: '顺序套色（课堂查表）',
    short: '罩染偏染料色，结果与入缸顺序有关',
    description:
      '按课堂发的 8×8 罩染查表取色：行是入缸前色、列是当次染料。查表不对称，例如黄→红得橙，红→黄仍是红；因此「连着两次入缸」与「白布直接进第二个缸」通常不一样。',
    mix: (base, dye) => GLAZE_TABLE[base]?.[dye] ?? unionMix(base, dye),
  },
  cover: {
    id: 'cover',
    name: '直接覆盖',
    short: '新染料完全盖住旧色',
    description:
      '当次染料直接成为露色区域的新颜色，与入缸前色无关。此方案下两次入缸的结果与只进第二个缸相同，可用来和前两种方案对照。',
    mix: (_base, dye) => dye,
  },
}

export const RULE_ORDER: RuleId[] = ['subtractive', 'glaze', 'cover']

export function glazeCell(base: ColorKey, dye: ColorKey): ColorKey {
  return GLAZE_TABLE[base]?.[dye] ?? unionMix(base, dye)
}
