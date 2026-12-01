// 曝光表核心数据结构

/** 段：一张画在一条轨上连续占用的帧区间 [start, end) */
export interface Segment {
  id: string;
  trackId: string;
  start: number;
  end: number;
  /** 明确留空时为 null，否则为画的 id */
  drawingId: string | null;
  /** 跟着具体画走的拍摄备注（留空段没有拍摄备注） */
  note?: string;
}

export type TrackKind = 'background' | 'puppet';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  /** 预览渲染时的横向位置（0~1） */
  anchorX: number;
  /** 预览渲染时的纵向位置（0~1） */
  anchorY: number;
  /** 预览缩放 */
  scale: number;
}

export interface Drawing {
  id: string;
  name: string;
  /** 纸偶姿态：只被 puppet 轨使用 */
  pose?: PuppetPose;
}

export type PuppetPose = 'idle' | 'stepL' | 'stepR' | 'reach' | 'duck';

/** 钉在帧号上的拍板提示，永远跟着帧号走，不会被推开 */
export interface Clapper {
  id: string;
  frame: number;
  label: string;
}

export interface Project {
  name: string;
  frameCount: number;
  fps: number;
  tracks: Track[];
  drawings: Drawing[];
  segments: Segment[];
  clappers: Clapper[];
  /** 最近编辑到哪帧，重新打开时恢复 */
  lastFrame: number;
}

/** 某一帧上某条轨的实际状态 */
export type CellKind = 'drawing' | 'empty' | 'unassigned';

export interface FrameCell {
  trackId: string;
  frame: number;
  kind: CellKind;
  segmentId?: string;
  drawingId?: string;
  note?: string;
  /** 该帧是否延用同一段的上一张（即不是段的首帧） */
  held: boolean;
}
