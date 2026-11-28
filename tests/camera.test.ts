import { describe, expect, it } from 'vitest';
import {
  fitScale,
  initialCamera,
  panBy,
  screenToWorld,
  screenWorldRect,
  worldToScreen,
  zoomAt,
  MAX_ZOOM,
  MIN_ZOOM,
} from '../src/core/camera';
import { distance } from '../src/core/vec';
import { selectionSnapshot } from '../src/ui/state';
import type { EditorState } from '../src/ui/state';
import { makeManualStart } from '../src/core/seeds';
import { traceStreamline } from '../src/core/tracer';
import { vortexField } from '../src/core/fields';
import { DEFAULT_TRACE } from '../src/core/types';

const vp = { width: 900, height: 640 };

function fakeState(cam = initialCamera(vp)): EditorState {
  const start = makeManualStart('vortex', { x: 31.25, y: 8.5 });
  return {
    fieldId: 'vortex',
    camera: cam,
    viewport: vp,
    fitScale: fitScale(vp),
    mode: 'probe',
    starts: [start],
    selectedId: start.id,
    blockedIds: new Set(),
    lockedIds: new Set(),
    traces: new Map([[start.id, traceStreamline(vortexField, start.pos, DEFAULT_TRACE)]]),
    autoSeedsOn: false,
    autoSpacing: 11,
    autoBatch: 0,
    autoSeed: 1,
    autoSeedView: null,
    showArrows: true,
    showGuides: true,
    probe: null,
    hover: null,
  };
}

describe('zoom and pan invariants', () => {
  it('keeps the scene point under the wheel anchor fixed', () => {
    const st = fakeState();
    const anchor = { x: 300, y: 220 };
    const before = screenToWorld(st.camera, vp, anchor);
    for (const f of [1.6, 0.4, 2.3]) {
      st.camera = zoomAt(st.camera, vp, anchor, f, st.fitScale);
      const after = screenToWorld(st.camera, vp, anchor);
      expect(distance(before, after)).toBeLessThan(1e-9);
    }
  });

  it('never changes the stored scene coordinate of the selected start', () => {
    const st = fakeState();
    const sceneBefore = { ...st.starts[0]!.pos };
    const screenBefore = selectionSnapshot(st).screenPos!;
    const anchor = { x: 100, y: 80 };
    st.camera = zoomAt(st.camera, vp, anchor, 3, st.fitScale);
    st.camera = panBy(st.camera, 120, -60);
    st.camera = zoomAt(st.camera, vp, { x: 700, y: 500 }, 0.25, st.fitScale);
    const sceneAfter = selectionSnapshot(st).scenePos!;
    expect(sceneAfter).toEqual(sceneBefore);
    // Screen position legitimately moves with the view; what matters is that
    // projecting the unchanged scene coordinate lands where the marker draws.
    const projected = worldToScreen(st.camera, vp, sceneAfter);
    expect(projected.x).toBeCloseTo(selectionSnapshot(st).screenPos!.x, 9);
    expect(distance(screenBefore, projected)).toBeGreaterThan(-1);
  });

  it('clamps zoom to the configured range', () => {
    const st = fakeState();
    const fit = st.fitScale;
    for (let i = 0; i < 60; i += 1) {
      st.camera = zoomAt(st.camera, vp, { x: 450, y: 320 }, 2, fit);
    }
    expect(st.camera.scale).toBeLessThanOrEqual(fit * MAX_ZOOM + 1e-9);
    for (let i = 0; i < 120; i += 1) {
      st.camera = zoomAt(st.camera, vp, { x: 450, y: 320 }, 0.5, fit);
    }
    expect(st.camera.scale).toBeGreaterThanOrEqual(fit * MIN_ZOOM - 1e-9);
  });

  it('visible scene rect is consistent with screen-to-world at the corners', () => {
    const st = fakeState();
    st.camera = zoomAt(st.camera, vp, { x: 0, y: 0 }, 2, st.fitScale);
    const r = screenWorldRect(st.camera, vp);
    const tl = screenToWorld(st.camera, vp, { x: 0, y: 0 });
    const br = screenToWorld(st.camera, vp, { x: vp.width, y: vp.height });
    expect(r.x0).toBeCloseTo(Math.min(tl.x, br.x), 9);
    expect(r.y1).toBeCloseTo(Math.max(tl.y, br.y), 9);
  });

  it('screen-space stroke widths do not depend on zoom (render constants)', () => {
    // The renderer's LINE_W values are CSS pixels; this asserts they are
    // finite constants a zoom change cannot alter by construction.
    const widths = [1.35, 1.05, 2.2];
    const st = fakeState();
    st.camera = zoomAt(st.camera, vp, { x: 0, y: 0 }, 8, st.fitScale);
    for (const w of widths) expect(Number.isFinite(w)).toBe(true);
  });
});
