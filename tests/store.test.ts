import { beforeEach, describe, expect, it, vi } from 'vitest';

async function loadStore() {
  vi.resetModules();
  localStorage.clear();
  return import('../src/store');
}

describe('store routes and undo scope', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('exposes the plan scope before a history jump', async () => {
    const store = await loadStore();
    store.loadScenario('cross-board');
    const oldest = store.engine.ops[0];
    store.requestUndo(oldest.id);
    const pending = store.pendingUndo.value;
    expect(pending).not.toBeNull();
    expect(pending!.plan.scopeBoardId).toBe('east');
    expect(pending!.plan.ops.length).toBeGreaterThanOrEqual(8);
    expect(pending!.plan.otherBoardIds).toContain('west');
    expect(pending!.plan.crossBoardOps.some((o) => o.id === oldest.id)).toBe(true);
    store.cancelUndo();
  });

  it('plain undo without a target runs immediately when the newest op is one board', async () => {
    const store = await loadStore();
    store.loadScenario('cross-board');
    // newest op is the east-only recolor
    const newest = store.engine.ops[store.engine.ops.length - 1];
    expect(newest.boardIds).toEqual(['east']);
    store.requestUndo();
    expect(store.pendingUndo.value).toBeNull();
    expect(store.engine.lastUndo?.label).toBe(newest.label);
  });

  it('an undo touching both walls records both boards and lets you locate each', async () => {
    const store = await loadStore();
    store.loadScenario('cross-board');
    store.selectBoard('east');
    store.requestUndo(store.engine.ops[0].id);
    store.confirmUndo();
    const batch = store.engine.lastUndo!;
    expect(batch.boardIds.sort()).toEqual(['east', 'west']);
    expect(store.undoLocatableTargets().map((t) => t.boardId).sort()).toEqual(['east', 'west']);
  });

  it('a new edit after undo starts a new route and keeps archived ops visible', async () => {
    const store = await loadStore();
    store.loadScenario('cross-board');
    const oldest = store.engine.ops[0];
    store.requestUndo(oldest.id);
    store.confirmUndo();
    expect(store.engine.currentRouteId).toBe(1);
    expect(store.engine.branchPending).toBe(true);
    expect(store.engine.archive.length).toBeGreaterThan(0);
    const routesBefore = store.routeList().length;
    // New edit opens route 2.
    store.selectBoard('east');
    store.createArrow({ x: 500, y: 500 });
    expect(store.engine.currentRouteId).toBe(2);
    expect(store.engine.ops[store.engine.ops.length - 1].branchStart).toBe(true);
    expect(store.routeList().length).toBeGreaterThan(routesBefore);
    const route2 = store.routeList().find((r) => r.routeId === 2)!;
    expect(route2.current).toBe(true);
    expect(route2.branchStart).toBe(true);
    const route1 = store.routeList().find((r) => r.routeId === 1)!;
    expect(route1.ops.length).toBe(0);
    expect(route1.archivedOps.length).toBeGreaterThan(0);
  });

  it('copy and move follow the group to the destination wall', async () => {
    const store = await loadStore();
    store.loadScenario('clean');
    store.selectBoard('east');
    const titleIds = store.boardById('east')!.items.filter((i) => i.groupId === 'g-east-title').map((i) => i.id);
    store.setSelection('east', titleIds);
    store.copyToOtherBoard();
    expect(store.engine.activeBoardId).toBe('west');
    const copied = store.selection.ids;
    expect(copied.length).toBe(titleIds.length);
    const west = store.boardById('west')!;
    expect(west.items.some((i) => copied.includes(i.id))).toBe(true);
    // originals still on east
    const east = store.boardById('east')!;
    expect(east.items.some((i) => titleIds.includes(i.id))).toBe(true);
  });

  it('locate brings an out-of-view item back and keeps per-board zoom', async () => {
    const store = await loadStore();
    store.loadScenario('clean');
    const east = store.boardById('east')!;
    east.view = { scale: 0.02, panX: 4000, panY: 4000, viewportW: 800, viewportH: 500 };
    const westView = { ...store.boardById('west')!.view };
    const item = east.items[0];
    store.locateItem('east', item.id);
    expect(store.engine.activeBoardId).toBe('east');
    expect(east.view.scale).toBeGreaterThan(0.02);
    expect(Math.abs(east.view.panX)).toBeLessThan(4000);
    expect(store.boardById('west')!.view.scale).toBe(westView.scale);
    expect(store.selection.ids).toEqual([item.id]);
  });

  it('per-board view is written to storage', async () => {
    const store = await loadStore();
    store.loadScenario('clean');
    store.setView('west', { scale: 0.3, panX: 12, panY: 34 });
    const raw = JSON.parse(localStorage.getItem('wall-layout-board/v2')!) as {
      state: { boards: { id: string; view: { scale: number; panX: number } }[] };
    };
    const west = raw.state.boards.find((b) => b.id === 'west')!;
    expect(west.view.scale).toBe(0.3);
    expect(west.view.panX).toBe(12);
  });
});
