import type { CameraState, Rect, Vec2 } from './types';
import { SceneExtent } from './fields';
import { clamp } from './vec';

export interface Viewport {
  /** Canvas backing size in CSS pixels. */
  width: number;
  height: number;
}

export const MIN_ZOOM = 0.35;
export const MAX_ZOOM = 9;

/** Scale that makes the whole scene extent fit with a margin. */
export function fitScale(vp: Viewport, margin = 0.92): number {
  return Math.min(
    (vp.width * margin) / (SceneExtent.x1 - SceneExtent.x0),
    (vp.height * margin) / (SceneExtent.y1 - SceneExtent.y0),
  );
}

export function initialCamera(vp: Viewport): CameraState {
  return { cx: 0, cy: 0, scale: fitScale(vp) };
}

export function worldToScreen(cam: CameraState, vp: Viewport, p: Vec2): Vec2 {
  return {
    x: vp.width / 2 + (p.x - cam.cx) * cam.scale,
    y: vp.height / 2 - (p.y - cam.cy) * cam.scale,
  };
}

export function screenToWorld(cam: CameraState, vp: Viewport, p: Vec2): Vec2 {
  return {
    x: cam.cx + (p.x - vp.width / 2) / cam.scale,
    y: cam.cy - (p.y - vp.height / 2) / cam.scale,
  };
}

/** Scene-space rectangle currently visible in the viewport. */
export function screenWorldRect(cam: CameraState, vp: Viewport): Rect {
  const tl = screenToWorld(cam, vp, { x: 0, y: 0 });
  const br = screenToWorld(cam, vp, { x: vp.width, y: vp.height });
  return {
    x0: Math.min(tl.x, br.x),
    y0: Math.min(tl.y, br.y),
    x1: Math.max(tl.x, br.x),
    y1: Math.max(tl.y, br.y),
  };
}

/**
 * Zoom about a screen anchor. The scene point under the anchor is invariant,
 * so selected starts and traced geometry never drift on screen or in data.
 */
export function zoomAt(
  cam: CameraState,
  vp: Viewport,
  anchor: Vec2,
  factor: number,
  fit: number,
): CameraState {
  const min = fit * MIN_ZOOM;
  const max = fit * MAX_ZOOM;
  const nextScale = clamp(cam.scale * factor, min, max);
  if (nextScale === cam.scale) return cam;
  const w = screenToWorld(cam, vp, anchor);
  return {
    cx: w.x - (anchor.x - vp.width / 2) / nextScale,
    cy: w.y + (anchor.y - vp.height / 2) / nextScale,
    scale: nextScale,
  };
}

/** Drag-pan by a screen delta, keeping the grabbed scene point under the cursor. */
export function panBy(cam: CameraState, dxScreen: number, dyScreen: number): CameraState {
  return { cx: cam.cx - dxScreen / cam.scale, cy: cam.cy + dyScreen / cam.scale, scale: cam.scale };
}

export function centerOn(cam: CameraState, p: Vec2): CameraState {
  return { cx: p.x, cy: p.y, scale: cam.scale };
}
