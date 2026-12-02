import type { Spec } from './types';

export interface Sample {
  id: string;
  name: string;
  description: string;
  text: string;
  /** 该样文推荐配合的规格（用于「数字撞行尾」等说明） */
  recommended?: { key: 'wide' | 'narrow'; spec: Spec; note: string };
}

export const DEFAULT_WIDE: Spec = { cols: 32, linesPerPage: 12 };
export const DEFAULT_NARROW: Spec = { cols: 18, linesPerPage: 12 };

export const SAMPLES: Sample[] = [
  {
    id: 'contrast',
    name: '基础点码对照',
    description: '字母与数字同形对照、大写提示点、数字号、常用标点',
    text: [
      'letters: abcdefghij',
      'digits: 1234567890',
      'Hello, Book Corner! A cat has 3 cats.',
      'Room A-101 has 12 books and 5 pens.',
    ].join('\n'),
  },
  {
    id: 'wrap-compare',
    name: '宽窄换行短文',
    description: '同一段英文 pangram，宽版与窄版断行、分页差异明显',
    text: 'The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs.',
  },
  {
    id: 'digit-edge',
    name: '连续数字撞行尾',
    description: '17 位连续数字：数字号 + 17 个数字恰好填满窄版 18 格的一行',
    text: 'Box 3: 12345678901234567 labels',
    recommended: {
      key: 'narrow',
      spec: DEFAULT_NARROW,
      note: '窄版 18 格下，数字号(3456) + 17 个数字点格 = 18 格，末位数字正好顶到行尾；切到宽版可看到整串回到第一行、不再顶行尾。',
    },
  },
  {
    id: 'unsupported',
    name: '不支持字符演示',
    description: '重音字母、emoji、货币符号、中文等：原位占位并给出原因，后续对应不错位',
    text: 'Café ☕ 图书角: 5 books, 3€ each, 2★ stickers!',
  },
];

export const DEFAULT_SAMPLE_ID = 'contrast';
