import { describe, expect, it } from 'vitest';
import { blankState, commitMove, copySelectionToBoard, executeRedo, executeUndo, moveSelectionToBoard, planUndo, commitItemEdit, commitRotate } from '../src/core/engine';
import { createSeed } from '../src/core/seed';
import { buildScenario } from '../src/core/scenarios';

function fresh() {
  const { boards, groups } = structuredClone(createSeed());
  return blankState(boards, groups);
}

describe('engine undo scoping', () => {
  it('normal undo reverts only the active board', () => {
    const s = fresh();
    const east = s.boards.find((b) => b.id === 'east')!;
    const west = s.boards.find((b) => b.id === 'west')!;
    commitMove(s, 'east', [{ id: east.items[0].id, before: { x: east.items[0].x, y: east.items[0].y }, after: { x: 100, y: 100 } }]);
    commitMove(s, 'west', [{ id: west.items[0].id, before: { x: west.items[0].x, y: west.items[0].y }, after: { x: 500, y: 400 } }]);
    const firstEast = east.items[0].id;
    const westPos = west.items[0].x;
    // Active board is east by default; undo should skip the newest west op.
    executeUndo(s);
    const e = s.boards.find((b) => b.id === 'east')!.items.find((i) => i.id === firstEast)!;
    expect(e.x).not.toBe(100);
    expect(s.boards.find((b) => b.id === 'west')!.items[0].x).toBe(westPos);
  });

  it('cross-board moves undo as one unit', () => {
    const s = fresh();
    const east = s.boards.find((b) => b.id === 'east')!;
    const west = s.boards.find((b) => b.id === 'west')!;
    const ids = east.items.filter((i) => i.groupId === 'g-east-title').map((i) => i.id);
    const beforeCountEast = east.items.length;
    const beforeCountWest = west.items.length;

    const op = moveSelectionToBoard(s, 'east', 'west', ids)!;
    expect(op.spansBoards).toBe(true);
    expect(s.boards.find((b) => b.id === 'east')!.items.length).toBe(beforeCountEast - ids.length);
    expect(s.boards.find((b) => b.id === 'west')!.items.length).toBe(beforeCountWest + ids.length);

    // Scoped to east, undo must still pull both sides back.
    s.activeBoardId = 'east';
    const plan = planUndo(s)!;
    expect(plan.ops).toHaveLength(1);
    expect(plan.crossBoardOps).toHaveLength(1);
    executeUndo(s);
    expect(s.boards.find((b) => b.id === 'east')!.items.length).toBe(beforeCountEast);
    expect(s.boards.find((b) => b.id === 'west')!.items.length).toBe(beforeCountWest);
  });

  it('undoing earlier op pulls later ops that touch the same items', () => {
    const s = fresh();
    const east = s.boards.find((b) => b.id === 'east')!;
    const item = east.items[0];
    const first = commitMove(s, 'east', [{ id: item.id, before: { x: item.x, y: item.y }, after: { x: item.x + 50, y: item.y } }])!;
    commitRotate(s, 'east', [{ id: item.id, before: item.rotation, after: 30 }]);
    const plan = planUndo(s, first.id)!;
    expect(plan.ops).toHaveLength(2);
    expect(plan.timelineOps).toHaveLength(1);
    executeUndo(s, first.id);
    const current = s.boards.find((b) => b.id === 'east')!.items.find((i) => i.id === item.id)!;
    expect(current.x).toBe(item.x);
    expect(current.rotation).toBe(item.rotation);
  });

  it('copy leaves the two copies independent', () => {
    const s = fresh();
    const east = s.boards.find((b) => b.id === 'east')!;
    const ids = east.items.filter((i) => i.groupId === 'g-east-title').map((i) => i.id);
    copySelectionToBoard(s, 'east', 'west', ids);
    const copies = s.boards.find((b) => b.id === 'west')!.items.filter((i) => i.groupId && i.groupId !== 'g-east-title' && i.groupId !== 'g-west-title');
    expect(copies.length).toBe(ids.length);
    // Editing a copy must not affect the original.
    commitItemEdit(s, 'west', copies[0].id, { text: 'X' });
    expect(s.boards.find((b) => b.id === 'east')!.items.find((i) => i.id === ids[0])!.text).not.toBe('X');
    // Undo of the copy must not touch the original either.
    const copyOp = s.ops.find((o) => o.kind === 'copy-group')!;
    s.activeBoardId = 'east';
    const plan = planUndo(s, copyOp.id)!;
    expect(plan.ops.map((o) => o.id)).toContain(copyOp.id);
    executeUndo(s, copyOp.id);
    expect(s.boards.find((b) => b.id === 'east')!.items.some((i) => i.id === ids[0])).toBe(true);
    expect(s.boards.find((b) => b.id === 'west')!.items.some((i) => i.id === copies[0].id)).toBe(false);
  });

  it('groups keep relative offsets after a cross-board move', () => {
    const s = fresh();
    const east = s.boards.find((b) => b.id === 'east')!;
    const ids = east.items.filter((i) => i.groupId === 'g-east-title').map((i) => i.id);
    const before = ids.map((id) => {
      const it = east.items.find((i) => i.id === id)!;
      return { id, dx: it.x - east.items.find((i) => i.id === ids[0])!.x, dy: it.y - east.items.find((i) => i.id === ids[0])!.y };
    });
    moveSelectionToBoard(s, 'east', 'west', ids);
    const west = s.boards.find((b) => b.id === 'west')!;
    const base = west.items.find((i) => i.id === ids[0])!;
    for (const b of before) {
      const it = west.items.find((i) => i.id === b.id)!;
      expect(Math.round(it.x - base.x)).toBe(Math.round(b.dx));
      expect(Math.round(it.y - base.y)).toBe(Math.round(b.dy));
    }
  });

  it('redo restores cross-board move', () => {
    const s = fresh();
    const east = s.boards.find((b) => b.id === 'east')!;
    const ids = east.items.filter((i) => i.groupId === 'g-east-title').map((i) => i.id);
    moveSelectionToBoard(s, 'east', 'west', ids);
    executeUndo(s);
    expect(s.boards.find((b) => b.id === 'east')!.items.some((i) => i.id === ids[0])).toBe(true);
    executeRedo(s);
    expect(s.boards.find((b) => b.id === 'east')!.items.some((i) => i.id === ids[0])).toBe(false);
    expect(s.boards.find((b) => b.id === 'west')!.items.some((i) => i.id === ids[0])).toBe(true);
  });

  it('new edit after undo starts a new route and clears redo', () => {
    const s = fresh();
    const east = s.boards.find((b) => b.id === 'east')!;
    const item = east.items[0];
    commitMove(s, 'east', [{ id: item.id, before: { x: item.x, y: item.y }, after: { x: item.x + 10, y: item.y } }]);
    executeUndo(s);
    const routeBefore = s.currentRouteId;
    commitMove(s, 'east', [{ id: item.id, before: { x: item.x, y: item.y }, after: { x: item.x + 20, y: item.y } }]);
    expect(s.currentRouteId).not.toBe(routeBefore);
    expect(s.redoStack).toHaveLength(0);
    expect(s.ops[s.ops.length - 1].branchStart).toBe(true);
  });
});

describe('seed scenario B', () => {
  it('contains a cross-board move plus later edits on both boards', () => {
    const s = buildScenario('cross-board');
    const cross = s.ops.filter((o) => o.spansBoards);
    expect(cross.length).toBeGreaterThanOrEqual(1);
    const moveOp = cross.find((o) => o.kind === 'move-group')!;
    expect(moveOp).toBeTruthy();
    // Later ops exist on both boards after the move.
    const after = s.ops.filter((o) => o.seq > moveOp.seq);
    expect(after.some((o) => o.boardIds.includes('east'))).toBe(true);
    expect(after.some((o) => o.boardIds.includes('west'))).toBe(true);
    // Undo of the move pulls later edits on both walls, including the copy
    // whose items carry ids derived from the moved group's operations.
    const plan = planUndo(s, moveOp.id)!;
    expect(plan.dependentOps.length).toBeGreaterThanOrEqual(4);
    expect(plan.changes).toBeDefined();
    // The copy only changes content on the target board, so it is not marked
    // as a two-board operation even though its source is the other wall.
    const copyOp = s.ops.find((o) => o.kind === 'copy-group')!;
    expect(copyOp.spansBoards).toBe(false);
    expect(copyOp.crossNote).toContain('东墙');
  });

  it('copy in scenario B is independent from the moved original', () => {
    const s = buildScenario('cross-board');
    const east = s.boards.find((b) => b.id === 'east')!;
    const west = s.boards.find((b) => b.id === 'west')!;
    const eastGroups = new Set(east.items.map((i) => i.groupId).filter(Boolean));
    const westGroups = new Set(west.items.map((i) => i.groupId).filter(Boolean));
    expect(eastGroups.has('g-east-title')).toBe(false);
    expect(westGroups.has('g-east-title')).toBe(true);
    const copiedGroup = [...eastGroups].find((g) => g && s.groups.find((x) => x.id === g)?.origin);
    expect(copiedGroup).toBeTruthy();
  });
});

describe('scenario B undo scopes', () => {
  it('rewinding the cross-board move pulls edits on both walls', () => {
    const s = buildScenario('cross-board');
    const moveOp = s.ops.find((o) => o.kind === 'move-group')!;
    const plan = planUndo(s, moveOp.id)!;
    const touched = new Set(plan.ops.flatMap((o) => o.boardIds));
    expect(touched.has('east')).toBe(true);
    expect(touched.has('west')).toBe(true);
    // Cross-board ops always come as a batch: the move itself is one op that
    // patches both boards, so a single undo entry restores both.
    expect(plan.crossBoardOps.some((o) => o.id === moveOp.id)).toBe(true);
    executeUndo(s, moveOp.id);
    const east = s.boards.find((b) => b.id === 'east')!;
    const west = s.boards.find((b) => b.id === 'west')!;
    expect(east.items.filter((i) => i.groupId === 'g-east-title')).toHaveLength(5);
    expect(west.items.some((i) => i.groupId === 'g-east-title')).toBe(false);
    // The copy made on the east wall is gone too (it derived from the moved group).
    expect(east.items.length).toBe(8);
  });

  it('normal undo on the other board does not disturb the first board', () => {
    const s = buildScenario('cross-board');
    const west = s.boards.find((b) => b.id === 'west')!;
    const before = new Map(west.items.map((i) => [i.id, { x: i.x, rotation: i.rotation }]));
    s.activeBoardId = 'east';
    const eastBefore = s.boards.find((b) => b.id === 'east')!.items.length;
    // Last east op is a style edit on the copy.
    executeUndo(s);
    expect(s.boards.find((b) => b.id === 'east')!.items.length).toBe(eastBefore);
    for (const [id, pos] of before) {
      if (!west.items.some((i) => i.id === id)) continue;
      const now = west.items.find((i) => i.id === id)!;
      expect(now.rotation).toBe(pos.rotation);
    }
  });
});
