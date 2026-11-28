/**
 * Built-in sample profiles, in millimetres, CCW seen from +Z.
 *
 * `rect`: plain rectangular box, the common plastic-box sample.
 * `short-edge`: an eight-sided box with two deliberately short edges; it shows
 * how a chamfer gets flagged and clamped by a short edge while long edges are
 * still fine.
 */

import type { EndConfig, Vec2 } from '../types';

export interface Preset {
  id: string;
  name: string;
  description: string;
  points: Vec2[];
  height: number;
  upper: EndConfig;
  lower: EndConfig;
}

export const PRESETS: Preset[] = [
  {
    id: 'rect',
    name: '长方盒 140 × 80 × 40',
    description: '四角矩形，四条边都足够长，适合先看整体亮线。',
    points: [
      [0, 0],
      [140, 0],
      [140, 80],
      [0, 80],
    ],
    height: 40,
    upper: { width: 4, segments: 1 },
    lower: { width: 3, segments: 1 },
  },
  {
    id: 'short-edge',
    name: '多边盒（含 5.657 mm 短边）',
    description: '六边凸轮廓：右侧上下两个切口各形成一条 5.657 mm 短边，每条只能容纳约 6.8 mm 倒角，默认请求 9 mm 会被标出并收窄。',
    points: [
      [0, 0],
      [136, 0],
      [140, 4],
      [140, 76],
      [136, 80],
      [0, 80],
    ],
    height: 42,
    upper: { width: 9, segments: 2 },
    lower: { width: 9, segments: 1 },
  },
];

export function presetById(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}
