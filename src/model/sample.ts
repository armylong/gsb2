import type { Project } from './types';
import { uid } from './id';

/**
 * 内置草案镜头：
 *  - 背景整条铺底
 *  - 两个纸偶轨各有跨多帧延用的画
 *  - 木偶 A 在 9~12 故意留空（藏到屏风后），其中第 11 帧有拍板 → 会被标警告
 *  - 末尾第 30 帧拍板落在未排区之外的留空段附近
 */
export function createSampleProject(): Project {
  const bg1 = 'draw_bg_room';
  const a1 = 'draw_a_idle';
  const a2 = 'draw_a_stepR';
  const a3 = 'draw_a_reach';
  const b1 = 'draw_b_idle';
  const b2 = 'draw_b_duck';
  const b3 = 'draw_b_stepL';

  return {
    name: '纸偶小景 · 第 1 镜',
    frameCount: 32,
    fps: 12,
    lastFrame: 0,
    tracks: [
      { id: 'track_bg', kind: 'background', name: '背景', anchorX: 0.5, anchorY: 0.42, scale: 1 },
      { id: 'track_a', kind: 'puppet', name: '木偶 · 阿棕', anchorX: 0.32, anchorY: 0.72, scale: 1 },
      { id: 'track_b', kind: 'puppet', name: '木偶 · 阿灰', anchorX: 0.68, anchorY: 0.7, scale: 0.92 },
    ],
    drawings: [
      { id: bg1, name: '室内底图' },
      { id: a1, name: '阿棕-站立', pose: 'idle' },
      { id: a2, name: '阿棕-右迈', pose: 'stepR' },
      { id: a3, name: '阿棕-伸手', pose: 'reach' },
      { id: b1, name: '阿灰-站立', pose: 'idle' },
      { id: b2, name: '阿灰-蹲下', pose: 'duck' },
      { id: b3, name: '阿灰-左迈', pose: 'stepL' },
    ],
    segments: [
      { id: uid('seg'), trackId: 'track_bg', start: 0, end: 32, drawingId: bg1 },
      {
        id: uid('seg'), trackId: 'track_a', start: 0, end: 6, drawingId: a1,
        note: '保持微笑，头部每两帧轻压 1mm',
      },
      { id: uid('seg'), trackId: 'track_a', start: 6, end: 9, drawingId: a2, note: '向右迈半步' },
      { id: uid('seg'), trackId: 'track_a', start: 9, end: 13, drawingId: null },
      { id: uid('seg'), trackId: 'track_a', start: 13, end: 20, drawingId: a3, note: '伸手等道具入画' },
      { id: uid('seg'), trackId: 'track_a', start: 20, end: 32, drawingId: a1, note: '收回站立' },

      { id: uid('seg'), trackId: 'track_b', start: 0, end: 8, drawingId: b1, note: '静站眨眼' },
      { id: uid('seg'), trackId: 'track_b', start: 8, end: 14, drawingId: b2, note: '蹲下系鞋带' },
      { id: uid('seg'), trackId: 'track_b', start: 14, end: 22, drawingId: b3, note: '向左挪位' },
      { id: uid('seg'), trackId: 'track_b', start: 22, end: 28, drawingId: null },
      { id: uid('seg'), trackId: 'track_b', start: 28, end: 32, drawingId: b1 },
    ],
    clappers: [
      { id: uid('clap'), frame: 0, label: '第 1 镜 开场' },
      { id: uid('clap'), frame: 11, label: '道具入画（阿棕留空中）' },
      { id: uid('clap'), frame: 24, label: '灯光变化' },
    ],
  };
}
