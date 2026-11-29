import type { Routine } from '../types';
import { v } from './geometry';

/**
 * 内置示例:6 人,两列 → 两排 → 半圆,副歌走三遍。
 * - S1(两列转两排)里 A 与 C 在同一直线对穿,第 2 拍挤到一起(直走冲突示例)
 * - P2 在 F3 把 A/F 终点互换;C 在 S2 临时退场再从指定边界入场
 * - P3 故意不给 F 的再入场安排,用于演示拍表上的缺入口标记
 */
export function createSampleRoutine(): Routine {
  return {
    collisionThreshold: 0.18,
    dancers: [
      { id: 'A', name: 'A', color: '#e6194b' },
      { id: 'B', name: 'B', color: '#3cb44b' },
      { id: 'C', name: 'C', color: '#4363d8' },
      { id: 'D', name: 'D', color: '#f58231' },
      { id: 'E', name: 'E', color: '#911eb4' },
      { id: 'F', name: 'F', color: '#0e8a8a' },
    ],
    boundaries: [
      { id: 'B_LEFT', name: '舞台左侧门', pos: v(-1.05, 0) },
      { id: 'B_RIGHT', name: '舞台右侧门', pos: v(1.05, 0) },
      { id: 'B_UP', name: '后场门', pos: v(0, 1.05) },
    ],
    formations: [
      {
        id: 'F1',
        name: '两列',
        holdBeats: 4,
        positions: {
          A: v(-0.5, -0.6),
          B: v(-0.5, 0),
          C: v(-0.5, 0.6),
          D: v(0.5, -0.6),
          E: v(0.5, 0),
          F: v(0.5, 0.6),
        },
      },
      {
        id: 'F2',
        name: '两排',
        holdBeats: 4,
        positions: {
          // 前排
          C: v(-0.6, -0.5),
          E: v(0, -0.5),
          F: v(0.3, -0.5),
          // 后排
          A: v(-0.6, 0.5),
          B: v(0, 0.5),
          D: v(0.7, 0.55),
        },
      },
      {
        id: 'F3',
        name: '半圆',
        holdBeats: 4,
        // 半径 0.95 的台后半圆,相邻落点间距约 0.46,不产生额外冲突
        positions: {
          A: v(0.9, 0.31),
          B: v(0.67, 0.67),
          C: v(0.29, 0.9),
          D: v(-0.29, 0.9),
          E: v(-0.67, 0.67),
          F: v(-0.9, 0.31),
        },
      },
    ],
    segments: [
      {
        id: 'S1',
        name: '两列转两排(直穿)',
        fromFormationId: 'F1',
        toFormationId: 'F2',
        beats: 4,
        waypoints: [],
      },
      {
        id: 'S2',
        name: '两排转半圆',
        fromFormationId: 'F2',
        toFormationId: 'F3',
        beats: 4,
        waypoints: [
          // B 先往台口绕一下再回到半圆,演示中途站点(同时与 A 的直走路线错开)
          { id: 'W_B1', dancerId: 'B', atBeat: 2, pos: v(0.35, -0.45) },
        ],
      },
    ],
    passes: [
      {
        id: 'P1',
        name: '第一遍(公用安排)',
        overrides: [],
        exits: [],
        entries: [],
      },
      {
        id: 'P2',
        name: '第二遍(A/F 互换 · C 临时退场)',
        overrides: [
          {
            formationId: 'F3',
            positions: {},
            swap: ['A', 'F'],
          },
        ],
        exits: [{ segmentId: 'S2', dancerId: 'C', atBeat: 2, boundaryId: 'B_UP' }],
        entries: [{ segmentId: 'S2', dancerId: 'C', atBeat: 3, boundaryId: 'B_LEFT' }],
      },
      {
        id: 'P3',
        name: '第三遍(缺入口示例)',
        overrides: [],
        // F 在 S1 第 3 拍从右侧门退场,F2 里仍有 F 的位置,却没有再入场安排
        exits: [{ segmentId: 'S1', dancerId: 'F', atBeat: 3, boundaryId: 'B_RIGHT' }],
        entries: [],
      },
    ],
  };
}
