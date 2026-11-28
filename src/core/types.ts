import type { Rect, Vec2 } from './vec';

export type FieldId = 'vortex' | 'confluence' | 'obstacle';

export type BlockCode = 'vortex-core' | 'solid-area' | 'confluence-core';

export interface BlockInfo {
  code: BlockCode;
  /** Short label for canvas badges. */
  label: string;
  /** Human sentence explaining why tracing cannot continue here. */
  reason: string;
}

export interface Landmark {
  kind: 'vortex' | 'solid' | 'inlets';
  center: Vec2;
  radius: number;
  label: string;
}

export interface FieldDecor {
  kind: FieldId;
  center: Vec2;
  /** Radius of the no-flow core / obstruction. */
  coreRadius: number;
  /** Secondary ring for the vortex eye or confluence ports. */
  eyeRadius?: number;
  ports?: Vec2[];
  flowDir?: Vec2;
}

export interface FlowField {
  id: FieldId;
  title: string;
  kicker: string;
  description: string;
  hint: string;
  extent: Rect;
  /** Velocity in scene units per second (synthetic, bounded). */
  sample(p: Vec2): Vec2;
  /** Geometric no-flow region; independent of a speed threshold. */
  block(p: Vec2): BlockInfo | null;
  landmark: Landmark;
  /** Extra scene decoration understood by the renderer. */
  decor: FieldDecor;
  /** Rotational sense around the landmark, if any. */
  swirlSense(p: Vec2): 'clockwise' | 'counter-clockwise' | null;
}

export type StopCode =
  | 'closed-loop'
  | 'out-of-frame'
  | 'zero-flow'
  | 'vortex-core'
  | 'solid-area'
  | 'confluence-core'
  | 'low-speed'
  | 'max-length'
  | 'start-blocked'
  | 'near-return'
  | 'orbital-loop'
  | 'probe-limit';

export interface StopInfo {
  code: StopCode;
  label: string;
  message: string;
  at: Vec2;
  /** Extra numeric detail used by the info panel. */
  detail?: Record<string, number>;
}

export interface PathLine {
  direction: 1 | -1;
  points: Vec2[];
  length: number;
  stop: StopInfo;
  closed: boolean;
  /** Total accumulated absolute turning angle in radians. */
  turning: number;
  /** Number of computed steps, useful for diagnostics. */
  steps: number;
  /** Scene-coordinate arc length at each point. */
  arcs: number[];
}

export interface TraceResult {
  start: Vec2;
  forward: PathLine;
  backward: PathLine;
  /** When a streamline closes, forward and backward legs are the same loop. */
  looped: boolean;
}

export type StartOrigin = 'manual' | 'auto';

export interface StartPoint {
  id: string;
  fieldId: FieldId;
  origin: StartOrigin;
  pos: Vec2;
  locked: boolean;
  /** Incremented when an auto batch is rolled. */
  batch: number;
  createdAt: number;
  /**
   * Automatic line carried over from a previous picture/view. It stays drawn
   * and flagged, but the next redistribution replaces it rather than
   * accumulating batches forever.
   */
  stale?: boolean;
}

export interface ProbeReading {
  pos: Vec2;
  v: Vec2;
  speed: number;
  angleDeg: number;
  blocked: BlockInfo | null;
  outside: boolean;
  swirl: 'clockwise' | 'counter-clockwise' | null;
}

export interface TraceSettings {
  /** Fixed arc-length step in scene units. */
  step: number;
  maxLength: number;
  stopSpeed: number;
  /** World-space closure tolerance; snapped to an exact ring when met. */
  closureTolerance: number;
  minLoopLength: number;
}

export const DEFAULT_TRACE: TraceSettings = {
  step: 1.0,
  maxLength: 5200,
  stopSpeed: 0.06,
  closureTolerance: 0.8,
  minLoopLength: 36,
};

/** Screen-space seed marker radius stays fixed; this is its world equivalent. */
export interface CameraState {
  /** Scene coordinate shown at the canvas centre. */
  cx: number;
  cy: number;
  /** CSS pixels per scene unit. */
  scale: number;
}

export interface ViewRect extends Rect {}

export type { Vec2 } from './vec';
export type { Rect } from './vec';
