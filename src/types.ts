// 领域模型:队形核对
// 舞台坐标约定(数据层永远不变):
//   x: +1 = 舞台左 (演员面向观众时的左手边), -1 = 舞台右
//   y: +1 = 台后 (upstage),      -1 = 台口 (downstage, 靠近观众)
// 镜像只改变屏幕投影方向, 不改这里的任何数据。

export interface Vec {
  x: number;
  y: number;
}

export interface Dancer {
  id: string;
  name: string;
  color: string;
}

/** 边界入口(再入场只能从指定边界进) */
export interface Boundary {
  id: string;
  name: string;
  /** 边界在舞台边缘上的位置 */
  pos: Vec;
}

export interface Formation {
  id: string;
  name: string;
  /** dancerId -> 舞台坐标; 不在表里表示该人此时在台下 */
  positions: Record<string, Vec>;
  /** 该队形保持的拍数(至少 1) */
  holdBeats: number;
}

/** 中途站点:某个人在某段过渡中的途经点 */
export interface Waypoint {
  id: string;
  dancerId: string;
  /** 落在本段第几拍经过(1..beats-1) */
  atBeat: number;
  pos: Vec;
}

export interface Segment {
  id: string;
  name: string;
  fromFormationId: string;
  toFormationId: string;
  /** 过渡占用拍数(>=2 时中途站才有意义) */
  beats: number;
  waypoints: Waypoint[];
}

export interface Exit {
  segmentId: string;
  dancerId: string;
  /** 从该段第几拍起不再参与(该拍走到边界, 之后不再参与路线核对) */
  atBeat: number;
  /** 从哪条边界离台,仅用于导出说明 */
  boundaryId?: string;
}

export interface Entry {
  segmentId: string;
  dancerId: string;
  /** 在该段第几拍回到台上 */
  atBeat: number;
  boundaryId: string;
}

/** 某一遍对某个队形的单独调整(覆盖公用站位) */
export interface FormationOverride {
  formationId: string;
  /** dancerId -> 单独站位 */
  positions: Record<string, Vec>;
  /** 双人终点互换:在该队形处两人交换落点 */
  swap?: [string, string];
}

export interface Pass {
  id: string;
  name: string;
  /** 对公用队形的单独调整 */
  overrides: FormationOverride[];
  exits: Exit[];
  entries: Entry[];
}

export interface Routine {
  dancers: Dancer[];
  boundaries: Boundary[];
  formations: Formation[];
  segments: Segment[];
  passes: Pass[];
  /** 冲突判定阈值(舞台坐标单位, 0~2) */
  collisionThreshold: number;
}

export type FrameSource = 'shared' | 'override' | 'swap';
export type FrameStatus = 'on' | 'off' | 'entering' | 'exiting';

export interface DancerFrame {
  dancerId: string;
  pos: Vec | null;
  source: FrameSource;
  status: FrameStatus;
  /** 该拍是否处于移动段(相对上一拍位置变化) */
  moving: boolean;
}

export interface Frame {
  passId: string;
  segmentId: string;
  /** 段内第几拍,从 1 开始 */
  beatInSegment: number;
  /** 整条时间线的第几拍,从 1 开始 */
  globalBeat: number;
  /** 该帧对应的队形 id(保持帧为当前队形,移动帧为目标队形) */
  formationId: string;
  kind: 'hold' | 'move';
  label: string;
  dancers: Record<string, DancerFrame>;
}

export type WarningKind = 'missing-entry' | 'missing-exit-boundary' | 'missing-entry-boundary' | 'stale-entry';

export interface RoutineWarning {
  kind: WarningKind;
  passId: string;
  segmentId: string;
  beat: number;
  dancerId: string;
  message: string;
}

export interface Conflict {
  passId: string;
  segmentId: string;
  beatInSegment: number;
  globalBeat: number;
  frameLabel: string;
  a: string;
  b: string;
  distance: number;
}

export interface Timeline {
  frames: Frame[];
  conflicts: Conflict[];
  warnings: RoutineWarning[];
}
