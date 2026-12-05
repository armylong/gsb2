import type { StageConfig } from '../types'

/**
 * 初始「同值对齐」起点：
 * 根 16 / 父框 560 / 卡片 20px / 内层 16px
 * 左留白 `32px` 与右留白 `2em`（2 × 内层 16 = 32）写法不同、数值相同，
 * 画面上两条标线应当对齐。
 */
export const DEFAULT_CONFIG: StageConfig = {
  rootFontSize: 16,
  pageWidth: 560,
  cardFont: '20px',
  innerFont: '16px',
  padLeft: '32px',
  padRight: '2em',
}

/** 参照框的初始「改动前」设定：两侧都用 2rem = 32px */
export const REFERENCE_INITIAL: StageConfig = {
  rootFontSize: 16,
  pageWidth: 560,
  cardFont: '16px',
  innerFont: '16px',
  padLeft: '2rem',
  padRight: '2rem',
}

export interface Preset {
  id: string
  /** 案例编号，如 A / B */
  code: string
  name: string
  /** 一句话点出「容易算反」的点 */
  trap: string
  /** 完整 CSS 写法（用于案例卡片展示） */
  cssSnippet: string
  /** 预期推算（与浏览器实测对照） */
  expectation: string[]
  config: StageConfig
}

/**
 * 内置案例 A：「两边都写 2，放进卡片就不一样宽」
 * 左 `2rem` 吃根字号 16 → 32px；右 `2em` 吃内层自己的字号。
 * 内层 `1em` 继承卡片 24px → 内层字号 24，于是右留白 = 2 × 24 = 48px。
 */
export const PRESET_A: Preset = {
  id: 'preset-a',
  code: 'A',
  name: '同名的 2，不同的命',
  trap: '两边都写「2」，但一边是 rem（看根字号），一边是 em（看内层自己的字号）；内层字号又是 1em 跟着卡片走。',
  cssSnippet: `html { font-size: 16px; }
.page  { width: 560px; }
.card  { font-size: 24px; }
.inner {
  font-size: 1em;            /* 1 × 卡片 24 = 24px */
  padding-left: 2rem;        /* 2 × 根 16 = 32px  */
  padding-right: 2em;         /* 2 × 内层自己 24 = 48px */
}`,
  expectation: [
    '卡片字号 = 24px（直接写 px）',
    '内层字号 = 1em × 卡片 24px = 24px（字号的 em 看父级）',
    '左留白 = 2rem × 根字号 16px = 32px',
    '右留白 = 2em × 内层自身 24px = 48px（留白的 em 看自己）',
    '同样写着 2，左右相差 16px，标线一长一短',
  ],
  config: {
    rootFontSize: 16,
    pageWidth: 560,
    cardFont: '24px',
    innerFont: '1em',
    padLeft: '2rem',
    padRight: '2em',
  },
}

/**
 * 内置案例 B：「两层字号套娃」
 * 根 16 → 卡片 `1.25em` = 20（第一层相对）→ 内层 `1.5em` = 30（第二层相对）
 * → 留白 `2em` 吃内层自己的 30 = 60px。
 * 容易算反成：2 × 卡片 20 = 40，或 2 × 根 16 = 32。
 */
export const PRESET_B: Preset = {
  id: 'preset-b',
  code: 'B',
  name: '两层 em 套娃',
  trap: '字号连套两层相对单位：卡片的 em 看根，内层的 em 看卡片；留白上的 em 不再看卡片，而是看内层已经算出来的字号。',
  cssSnippet: `html { font-size: 16px; }
.page  { width: 600px; }
.card  { font-size: 1.25em; }  /* 1.25 × 根 16 = 20px */
.inner {
  font-size: 1.5em;            /* 1.5 × 卡片 20 = 30px */
  padding-left: 2em;           /* 2 × 内层 30 = 60px */
  padding-right: 2em;          /* 同上 = 60px */
}`,
  expectation: [
    '卡片字号 = 1.25em × 根字号 16px = 20px（第 1 层）',
    '内层字号 = 1.5em × 卡片 20px = 30px（第 2 层）',
    '左右留白 = 2em × 内层自身 30px = 60px（不是 40，也不是 32）',
    '卡片内容宽 = 600 - 96 = 504px；内层内容宽 = 504 - 3 - 120 = 381px',
  ],
  config: {
    rootFontSize: 16,
    pageWidth: 600,
    cardFont: '1.25em',
    innerFont: '1.5em',
    padLeft: '2em',
    padRight: '2em',
  },
}

/** 一键回到「写法不同、数值相同」的对齐起点 */
export const ALIGN_PRESET: Preset = {
  id: 'align-start',
  code: '≡',
  name: '同值对齐起点',
  trap: '32px 与 2em（内层 16px）都等于 32px：写法不同，标线末端应当对齐。',
  cssSnippet: `html { font-size: 16px; }
.card  { font-size: 20px; }
.inner { font-size: 16px;
  padding-left: 32px;
  padding-right: 2em;   /* 2 × 16 = 32px */
}`,
  expectation: ['左留白 32px = 右留白 2em × 内层 16px = 32px', '两条尺寸线等长，内容居中'],
  config: { ...DEFAULT_CONFIG },
}

export const ALL_PRESETS: Preset[] = [PRESET_A, PRESET_B, ALIGN_PRESET]

export const ALL_CONTROL_KEYS = [
  'root',
  'pageWidth',
  'cardFont',
  'innerFont',
  'padLeft',
  'padRight',
] as const
