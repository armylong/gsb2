/**
 * 可切换的示例场景。全部为纯数据，由 App.applyPreset 落地。
 *
 * 视角与取样点经过几何核算：斜视眼点 (3.0, 5.6, 3.4) 下，
 * 样板在地板上的直线投影 footprint 仍覆盖原点附近的取样点；
 * 空白点放在所有 footprint 之外。
 */

export type SlabId = 'A' | 'B' | 'C';

export interface PresetSlab {
  id: SlabId;
  enabled: boolean;
  color: string;
  strength: number;
  dRef: number;
  thickness: number;
  width: number;
  depth: number;
  position: [number, number, number];
  rotationY: number;
}

export interface Preset {
  name: string;
  description: string;
  slabs: PresetSlab[];
  /** 底板取样点 [x, z] */
  samples: Array<[number, number]>;
  cameraPos: [number, number, number];
  cameraTarget: [number, number, number];
}

const OBLIQUE_EYE: [number, number, number] = [3.0, 5.6, 3.4];

export const PRESETS: Preset[] = [
  {
    name: '单层 · 正视与斜视',
    description: '一块红色样板，取样覆盖中心、近边缘与板外空白',
    slabs: [
      {
        id: 'A', enabled: true, color: '#e23b3b', strength: 0.45, dRef: 1,
        thickness: 0.5, width: 4, depth: 4,
        position: [0, 1.6, 0], rotationY: 0,
      },
      {
        id: 'B', enabled: false, color: '#2f7fe0', strength: 0.45, dRef: 1,
        thickness: 0.5, width: 4, depth: 4,
        position: [0, 2.25, 0], rotationY: 0,
      },
      {
        id: 'C', enabled: false, color: '#37b24d', strength: 0.45, dRef: 1,
        thickness: 0.5, width: 4, depth: 4,
        position: [0, 2.9, 0], rotationY: 0,
      },
    ],
    samples: [
      [0.13, 0.07], // 中心附近：正视/斜视都整段穿透（避开棋盘格角点）
      [1.42, 0.93], // 斜视 footprint 内部（避开棋盘格整数边界）
      [0.35, 0.27], // 靠近斜视投影近边
      [-6.5, -4.5], // 视野内且在所有 footprint 外的空白点（保留底板原色）
    ],
    cameraPos: OBLIQUE_EYE,
    cameraTarget: [0, 1.1, 0],
  },
  {
    name: '两层重叠 · 叠色变暗',
    description: '红 + 青两片上下叠放，重叠处两种吸收相乘',
    slabs: [
      {
        id: 'A', enabled: true, color: '#e23b3b', strength: 0.5, dRef: 1,
        thickness: 0.5, width: 4, depth: 4,
        position: [0, 1.6, 0], rotationY: 0,
      },
      {
        id: 'B', enabled: true, color: '#22b8a6', strength: 0.5, dRef: 1,
        thickness: 0.5, width: 4, depth: 4,
        position: [0, 2.25, 0], rotationY: 0,
      },
      {
        id: 'C', enabled: false, color: '#37b24d', strength: 0.45, dRef: 1,
        thickness: 0.5, width: 4, depth: 4,
        position: [0, 2.9, 0], rotationY: 0,
      },
    ],
    samples: [
      [0.13, 0.07],
      [1.42, 0.93],
      [0.35, 0.27],
      [-6.5, -4.5],
    ],
    cameraPos: OBLIQUE_EYE,
    cameraTarget: [0, 1.4, 0],
  },
  {
    name: '前后错位 · 调前后位置',
    description: '两片在高度和水平方向错开，观察单片区、重叠区与空白区',
    slabs: [
      {
        id: 'A', enabled: true, color: '#e23b3b', strength: 0.5, dRef: 1,
        thickness: 0.5, width: 3.2, depth: 3.2,
        position: [-0.9, 1.6, 0], rotationY: 0,
      },
      {
        id: 'B', enabled: true, color: '#2f7fe0', strength: 0.5, dRef: 1,
        thickness: 0.5, width: 3.2, depth: 3.2,
        position: [0.9, 2.25, 0.5], rotationY: 0,
      },
      {
        id: 'C', enabled: false, color: '#37b24d', strength: 0.45, dRef: 1,
        thickness: 0.5, width: 3.2, depth: 3.2,
        position: [0, 2.9, 0], rotationY: 0,
      },
    ],
    samples: [
      [-0.9, 0.13],  // 仅红片
      [1.6, 1.27],   // 仅蓝片
      [0.07, 0.33],  // 重叠区
      [-7.6, -5.3],  // 视野内且在 footprint 外的空白点（避开棋盘格角点）
    ],
    cameraPos: [3.8, 6.0, 4.2],
    cameraTarget: [0, 1.3, 0],
  },
  {
    name: '交换顺序对照',
    description: '两片覆盖范围完全相同，交换前后位置后读数应保持',
    slabs: [
      {
        id: 'A', enabled: true, color: '#e23b3b', strength: 0.5, dRef: 1,
        thickness: 0.5, width: 4, depth: 4,
        position: [0, 1.6, 0], rotationY: 0,
      },
      {
        id: 'B', enabled: true, color: '#2f7fe0', strength: 0.35, dRef: 1,
        thickness: 0.5, width: 4, depth: 4,
        position: [0, 2.25, 0], rotationY: 0,
      },
      {
        id: 'C', enabled: false, color: '#37b24d', strength: 0.45, dRef: 1,
        thickness: 0.5, width: 4, depth: 4,
        position: [0, 2.9, 0], rotationY: 0,
      },
    ],
    samples: [
      [0.13, 0.07],
      [1.23, 0.87],
      [-6.5, -4.5],
    ],
    cameraPos: OBLIQUE_EYE,
    cameraTarget: [0, 1.4, 0],
  },
];
