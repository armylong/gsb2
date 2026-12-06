import type { BoxSample } from '../types'

/**
 * 四只虚构直筒纸盒，粗细各不相同。
 * 尺寸一律按毫米，方便直接按 1:1 打印。
 */
export const SAMPLE_BOXES: BoxSample[] = [
  {
    id: 'slim-tube',
    name: '细筒 · 茶条筒',
    subtitle: '周长 180 mm · 单圈',
    note: '细筒最会把整段字挤到接缝上，先在这里看清搭接层是怎么压住字的。',
    circumference: 180,
    featured: true,
    rings: [
      {
        id: 'slim-a',
        name: '主圈',
        height: 34,
        overlap: 26,
        offset: 0,
        items: [
          { id: 'slim-a-1', kind: 'text', s: 24, t: 17, w: 52, h: 8, text: 'NO.071', color: '#22313f' },
          { id: 'slim-a-2', kind: 'arrow', s: 86, t: 12, w: 30, h: 9, color: '#c2410c', dir: 1 },
          { id: 'slim-a-3', kind: 'block', s: 122, t: 6, w: 24, h: 12, color: '#0f766e' },
          { id: 'slim-a-4', kind: 'text', s: 151, t: 18, w: 36, h: 8, text: 'TEA-3', color: '#22313f' },
          { id: 'slim-a-5', kind: 'block', s: 176, t: 8, w: 22, h: 16, color: '#b45309' },
        ],
      },
    ],
  },
  {
    id: 'mid-tube',
    name: '中筒 · 酱料筒',
    subtitle: '周长 260 mm · 双圈',
    note: '两条纸圈叠放，上下圈的正面标记最能说明滚动的相位差，第二圈可以偏开。',
    circumference: 260,
    rings: [
      {
        id: 'mid-a',
        name: '上圈',
        height: 46,
        overlap: 34,
        offset: 0,
        items: [
          { id: 'mid-a-1', kind: 'text', s: 44, t: 24, w: 76, h: 12, text: 'SAUCE 260', color: '#1f2937' },
          { id: 'mid-a-2', kind: 'arrow', s: 128, t: 16, w: 40, h: 10, color: '#b91c1c', dir: 1 },
          { id: 'mid-a-3', kind: 'block', s: 178, t: 8, w: 34, h: 18, color: '#2563eb' },
          { id: 'mid-a-4', kind: 'text', s: 224, t: 26, w: 52, h: 10, text: 'LOT 9', color: '#1f2937' },
          { id: 'mid-a-5', kind: 'block', s: 256, t: 10, w: 30, h: 15, color: '#0d9488' },
          { id: 'mid-a-6', kind: 'text', s: 20, t: 27, w: 13, h: 8, text: 'NO', color: '#6b7280' },
        ],
      },
      {
        id: 'mid-b',
        name: '下圈',
        height: 38,
        overlap: 30,
        offset: 86,
        items: [
          { id: 'mid-b-1', kind: 'text', s: 60, t: 19, w: 58, h: 10, text: 'MADE 1206', color: '#334155' },
          { id: 'mid-b-2', kind: 'arrow', s: 140, t: 13, w: 34, h: 8, color: '#a16207', dir: -1 },
          { id: 'mid-b-3', kind: 'block', s: 188, t: 7, w: 26, h: 13, color: '#7c3aed' },
          { id: 'mid-b-4', kind: 'text', s: 242, t: 19, w: 42, h: 9, text: 'SH 3', color: '#334155' },
          { id: 'mid-b-5', kind: 'block', s: 21, t: 8, w: 13, h: 11, color: '#a16207' },
        ],
      },
    ],
  },
  {
    id: 'wide-tube',
    name: '宽筒 · 收纳筒',
    subtitle: '周长 420 mm · 双圈',
    note: '宽筒上文字摊得很开，正面看没问题，转到背面才发现搭接段藏了半个色块。',
    circumference: 420,
    rings: [
      {
        id: 'wide-a',
        name: '上圈',
        height: 68,
        overlap: 20,
        offset: 0,
        items: [
          { id: 'wide-a-1', kind: 'text', s: 36, t: 36, w: 110, h: 17, text: 'STORAGE 420', color: '#111827' },
          { id: 'wide-a-2', kind: 'arrow', s: 160, t: 24, w: 56, h: 14, color: '#0891b2', dir: 1 },
          { id: 'wide-a-3', kind: 'block', s: 240, t: 12, w: 46, h: 24, color: '#d97706' },
          { id: 'wide-a-4', kind: 'text', s: 330, t: 36, w: 76, h: 14, text: 'BIN 2/3', color: '#111827' },
          { id: 'wide-a-5', kind: 'block', s: 410, t: 14, w: 30, h: 18, color: '#db2777' },
        ],
      },
      {
        id: 'wide-b',
        name: '下圈',
        height: 52,
        overlap: 16,
        offset: 140,
        items: [
          { id: 'wide-b-1', kind: 'text', s: 88, t: 28, w: 92, h: 13, text: 'UNIT / B', color: '#374151' },
          { id: 'wide-b-2', kind: 'block', s: 250, t: 10, w: 34, h: 16, color: '#16a34a' },
          { id: 'wide-b-3', kind: 'arrow', s: 310, t: 18, w: 40, h: 10, color: '#ea580c', dir: -1 },
          { id: 'wide-b-4', kind: 'block', s: 400, t: 12, w: 24, h: 14, color: '#0284c7' },
        ],
      },
    ],
  },
  {
    id: 'jumbo-tube',
    name: '粗筒 · 卷材筒',
    subtitle: '周长 640 mm · 双圈',
    note: '粗筒上搭接比例看起来轻，其实 30 mm 的搭接已经把纸头最后一个字切去大半。',
    circumference: 640,
    rings: [
      {
        id: 'jumbo-a',
        name: '上圈',
        height: 92,
        overlap: 30,
        offset: 0,
        items: [
          { id: 'jumbo-a-1', kind: 'text', s: 60, t: 49, w: 150, h: 24, text: 'ROLL 640', color: '#0f172a' },
          { id: 'jumbo-a-2', kind: 'arrow', s: 236, t: 34, w: 74, h: 18, color: '#be123c', dir: 1 },
          { id: 'jumbo-a-3', kind: 'block', s: 330, t: 16, w: 60, h: 30, color: '#0d9488' },
          { id: 'jumbo-a-4', kind: 'text', s: 430, t: 49, w: 118, h: 20, text: 'BATCH 4', color: '#0f172a' },
          { id: 'jumbo-a-5', kind: 'block', s: 594, t: 20, w: 72, h: 34, color: '#c026d3' },
        ],
      },
      {
        id: 'jumbo-b',
        name: '下圈',
        height: 70,
        overlap: 24,
        offset: 220,
        items: [
          { id: 'jumbo-b-1', kind: 'text', s: 120, t: 38, w: 140, h: 20, text: 'SERIES 7A', color: '#1e293b' },
          { id: 'jumbo-b-2', kind: 'block', s: 320, t: 14, w: 54, h: 22, color: '#2563eb' },
          { id: 'jumbo-b-3', kind: 'arrow', s: 460, t: 30, w: 62, h: 15, color: '#ca8a04', dir: -1 },
          { id: 'jumbo-b-4', kind: 'text', s: 604, t: 38, w: 54, h: 15, text: 'QC-2', color: '#1e293b' },
        ],
      },
    ],
  },
]

export function findSample(id: string): BoxSample {
  return SAMPLE_BOXES.find((sample) => sample.id === id) ?? SAMPLE_BOXES[0]
}

/** 深拷贝一只样品 */
export function cloneSample(sample: BoxSample): BoxSample {
  return {
    ...sample,
    rings: sample.rings.map((ring) => ({ ...ring, items: ring.items.map((item) => ({ ...item })) })),
  }
}

/** 页面打开时用的内置样例：中筒双圈，正面一眼能看到跨缝的文字 */
export const DEFAULT_SAMPLE_ID = 'mid-tube'
