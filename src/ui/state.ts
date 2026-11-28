import type { CameraState, FieldId, PathLine, Rect, StartPoint, StopInfo, TraceResult, Vec2 } from '../core/types';
import type { Viewport } from '../core/camera';
import { screenToWorld } from '../core/camera';

export type EditorMode = 'probe' | 'place' | 'pan';

export type PointerAction =
  | { kind: 'probe'; pos: Vec2 }
  | { kind: 'place'; pos: Vec2 }
  | { kind: 'select'; pos: Vec2 }
  | { kind: 'pan'; dx: number; dy: number }
  | { kind: 'zoom'; factor: number; anchor: Vec2 }
  | { kind: 'drag-start'; id: string; pos: Vec2 };

export interface EditorState {
  fieldId: FieldId;
  camera: CameraState;
  viewport: Viewport;
  fitScale: number;
  mode: EditorMode;
  starts: StartPoint[];
  selectedId: string | null;
  /** Starts that fell into a no-flow region after a field switch. */
  blockedIds: Set<string>;
  /** Starts that were manually locked (persist across reseeds / switches). */
  lockedIds: Set<string>;
  traces: Map<string, TraceResult>;
  autoSeedsOn: boolean;
  autoSpacing: number;
  autoBatch: number;
  autoSeed: number;
  /** Scene rect the last auto batch was rolled in, for exact reproduction. */
  autoSeedView: Rect | null;
  showArrows: boolean;
  showGuides: boolean;
  probe: Vec2 | null;
  hover: Vec2 | null;
  desiredField?: FieldId;
}

export interface SelectionSnapshot {
  id: string | null;
  scenePos: Vec2 | null;
  screenPos: Vec2 | null;
}

/** Screen position of a start marker is derived from the camera, never stored. */
export function selectionSnapshot(state: EditorState): SelectionSnapshot {
  if (!state.selectedId) return { id: null, scenePos: null, screenPos: null };
  const s = state.starts.find((x) => x.id === state.selectedId);
  if (!s) return { id: null, scenePos: null, screenPos: null };
  return {
    id: s.id,
    scenePos: s.pos,
    screenPos: {
      x: state.viewport.width / 2 + (s.pos.x - state.camera.cx) * state.camera.scale,
      y: state.viewport.height / 2 - (s.pos.y - state.camera.cy) * state.camera.scale,
    },
  };
}

/** Scene coordinate under a screen point; used for click placement. */
export function clickScenePos(state: EditorState, screenPos: Vec2): Vec2 {
  return screenToWorld(state.camera, state.viewport, screenPos);
}

export function nextSeed(previous: number): number {
  // Deterministic increment so batches are revisitable via the seed stepper.
  return (previous + 1) % 100000;
}

export interface StopPair {
  forward: StopInfo;
  backward: StopInfo;
}

export function stopsOf(trace: TraceResult): StopPair {
  return { forward: trace.forward.stop, backward: trace.backward.stop };
}

export function pathStats(line: PathLine): { length: number; turns: number; points: number } {
  return { length: line.length, turns: line.turning / (2 * Math.PI), points: line.points.length };
}

/** Export-friendly plain JSON: scene coordinates only, no screen pixels. */
export interface PathExportPoint {
  x: number;
  y: number;
  /** Scene-space accumulated arc length from the start. */
  s: number;
}

export interface PathExportLeg {
  direction: 'forward' | 'backward';
  stop: {
    code: string;
    label: string;
    message: string;
    at: { x: number; y: number };
    detail?: Record<string, number>;
  };
  closed: boolean;
  length: number;
  turns: number;
  points: PathExportPoint[];
}

export interface PathExportStart {
  id: string;
  field: FieldId;
  origin: 'manual' | 'auto';
  locked: boolean;
  scenePos: { x: number; y: number };
  legs: PathExportLeg[];
}

export interface PathExport {
  version: 2;
  exportedAt: string;
  field: {
    id: FieldId;
    title: string;
    extent: { x0: number; y0: number; x1: number; y1: number };
  };
  view: {
    camera: { cx: number; cy: number; scale: number };
    visibleSceneRect: { x0: number; y0: number; x1: number; y1: number };
  };
  /** Explicit note so nobody mistakes these numbers for screen pixels. */
  coordinateSpace: 'scene';
  starts: PathExportStart[];
}

const toPoint = (p: Vec2, s: number): PathExportPoint => ({
  x: round(p.x),
  y: round(p.y),
  s: round(s),
});

const round = (n: number): number => Math.round(n * 1e4) / 1e4;

export function buildPathExport(
  state: EditorState,
  fieldTitle: string,
  fieldExtent: PathExport['field']['extent'],
  visibleSceneRect: PathExport['view']['visibleSceneRect'],
  now = new Date(),
): PathExport {
  const starts: PathExportStart[] = [];
  for (const start of state.starts) {
    const trace = state.traces.get(start.id);
    if (!trace) continue;
    const legs: PathExportLeg[] = [];
    const legOf = (leg: PathLine, direction: 'forward' | 'backward'): PathExportLeg => ({
      direction,
      stop: {
        code: leg.stop.code,
        label: leg.stop.label,
        message: leg.stop.message,
        at: { x: round(leg.stop.at.x), y: round(leg.stop.at.y) },
        ...(leg.stop.detail ? { detail: leg.stop.detail } : {}),
      },
      closed: leg.closed,
      length: round(leg.length),
      turns: round(leg.turning / (2 * Math.PI)),
      points: leg.points.map((p, i) => toPoint(p, leg.arcs[i] ?? 0)),
    });
    legs.push(legOf(trace.forward, 'forward'));
    if (!trace.looped) legs.push(legOf(trace.backward, 'backward'));
    starts.push({
      id: start.id,
      field: start.fieldId,
      origin: start.origin,
      locked: start.locked,
      scenePos: { x: round(start.pos.x), y: round(start.pos.y) },
      legs,
    });
  }
  return {
    version: 2,
    exportedAt: now.toISOString(),
    field: { id: state.fieldId, title: fieldTitle, extent: { ...fieldExtent } },
    view: {
      camera: { ...state.camera },
      visibleSceneRect,
    },
    coordinateSpace: 'scene',
    starts,
  };
}

/** CSV variant for quick spreadsheet checks: one row per path vertex. */
export function buildPathCsv(state: EditorState): string {
  const rows = ['start_id,field,direction,index,x,y,s,stop_code,closed'];
  for (const start of state.starts) {
    const trace = state.traces.get(start.id);
    if (!trace) continue;
    const legs: Array<[PathLine, string]> = [[trace.forward, 'forward']];
    if (!trace.looped) legs.push([trace.backward, 'backward']);
    for (const [leg, dir] of legs) {
      leg.points.forEach((p, i) => {
        rows.push(
          `${start.id},${start.fieldId},${dir},${i},${p.x.toFixed(4)},${p.y.toFixed(4)},${(leg.arcs[i] ?? 0).toFixed(4)},${leg.stop.code},${leg.closed}`,
        );
      });
    }
  }
  return rows.join('\n');
}

export function formatAngle(deg: number): string {
  return `${deg >= 0 ? '' : ''}${deg.toFixed(1)}°`;
}

/** Friendly direction name by screen angle (y-up scene text convention). */
export function directionName(deg: number): string {
  const n = ((deg % 360) + 360) % 360;
  const names: Array<[number, string]> = [
    [0, '向右'],
    [45, '右上'],
    [90, '向上'],
    [135, '左上'],
    [180, '向左'],
    [225, '左下'],
    [270, '向下'],
    [315, '右下'],
  ];
  let best = names[0]!;
  let bestD = 1e9;
  for (const [a, name] of names) {
    let d = Math.abs(n - a);
    d = Math.min(d, 360 - d);
    if (d < bestD) {
      bestD = d;
      best = [a, name];
    }
  }
  return best[1];
}
