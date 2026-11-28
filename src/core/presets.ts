import type { ProfilePoint } from './types';

export interface Preset {
  id: string;
  label: string;
  description: string;
  points: ProfilePoint[];
}

const pt = (r: number, y: number, sharp = false): ProfilePoint => ({ r, y, sharp });

/**
 * 程序生成的样杯。全部按逆时针排列：
 * 外底 -> 外口 -> 杯口 -> 内口 -> 内底 -> 闭合。
 */
export const PRESETS: Preset[] = [
  {
    id: 'hollow-cup',
    label: '空心杯',
    description: '平底、厚杯口的标准空心杯，内外壁与杯口三段分明',
    points: [
      pt(0.35, 0.0),
      pt(0.55, 0.0),
      pt(0.62, 0.15),
      pt(0.68, 1.1),
      pt(0.66, 1.25),
      pt(0.52, 1.25), // 杯口内侧起点
      pt(0.5, 1.1),
      pt(0.46, 0.25),
      pt(0.35, 0.2), // 内底
    ],
  },
  {
    id: 'shallow-plate',
    label: '浅盘',
    description: '低矮宽沿的浅盘，内壁平缓、盘沿圆润',
    points: [
      pt(0.2, 0.0),
      pt(0.9, 0.0),
      pt(1.15, 0.05),
      pt(1.25, 0.18),
      pt(1.2, 0.28),
      pt(1.05, 0.26),
      pt(0.7, 0.16),
      pt(0.2, 0.12),
    ],
  },
  {
    id: 'tip-bowl',
    label: '尖底碗',
    description: '内外底都落在轴线上，车出来是封闭的尖底，零半径点示例',
    points: [
      pt(0.0, 0.0, true), // 外尖点（轴上）
      pt(0.35, 0.25),
      pt(0.75, 0.7),
      pt(0.85, 0.95),
      pt(0.78, 1.05),
      pt(0.62, 0.95),
      pt(0.3, 0.45),
      pt(0.0, 0.18, true), // 内尖点（轴上）
    ],
  },
  {
    id: 'cylinder',
    label: '直筒杯（对照）',
    description: '规则圆柱，用来对照检查面数、封口与面朝向',
    points: [
      pt(0.5, 0.0),
      pt(0.6, 0.0),
      pt(0.6, 1.0),
      pt(0.5, 1.0),
    ],
  },
  {
    id: 'crease-cup',
    label: '内壁折角杯',
    description: '内壁带一道硬折角，折角点两侧法线断开形成棱线',
    points: [
      pt(0.4, 0.0),
      pt(0.58, 0.0),
      pt(0.62, 1.1),
      pt(0.5, 1.18),
      pt(0.48, 0.75),
      pt(0.3, 0.55, true), // 内壁硬折角
      pt(0.3, 0.2),
      pt(0.4, 0.15),
    ],
  },
];
