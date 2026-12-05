import type { Board, EngineState, Group } from '../types';
import {
  blankState,
  commitItemEdit,
  commitMove,
  commitRotate,
  copySelectionToBoard,
  moveSelectionToBoard,
  normalizeAngle,
} from './engine';
import { createSeed } from './seed';
import { clone } from './clone';

export interface Scenario {
  id: string;
  name: string;
  description: string;
  build: () => EngineState;
}

function titleIds(board: Board, groupId: string): string[] {
  return board.items.filter((i) => i.groupId === groupId).map((i) => i.id);
}

function cloneSeed(): { boards: Board[]; groups: Group[] } {
  return clone(createSeed());
}

function buildClean(): EngineState {
  const { boards, groups } = cloneSeed();
  const state = blankState(boards, groups);
  state.activeBoardId = 'east';
  return state;
}

/**
 * Reference example: the east wall's headline group is moved to the west wall,
 * then both walls are edited afterwards. It also includes a later copy back to
 * the east wall so the two copies are independently editable, plus edits on
 * both sides — exactly the situation where a board-scoped undo is not enough.
 */
function buildCrossBoard(): EngineState {
  const { boards, groups } = cloneSeed();
  const state = blankState(boards, groups);
  state.activeBoardId = 'east';

  const east = state.boards.find((b) => b.id === 'east')!;
  const west = state.boards.find((b) => b.id === 'west')!;

  // 1) Cross-board move: entire east headline group moves to the west wall.
  moveSelectionToBoard(state, 'east', 'west', titleIds(east, 'g-east-title'));
  const moved = west.items.filter((i) => i.groupId === 'g-east-title');
  // Land the moved group on the west wall's lower band so it sits clear of
  // the west wall's own headline.
  commitMove(
    state,
    'west',
    moved.map((i) => ({ id: i.id, before: { x: i.x, y: i.y }, after: { x: i.x, y: 1940 } })),
  );
  // Nudge two letters so relative offsets differ from the east original.
  const nudged = moved.slice(0, 2);
  commitMove(
    state,
    'west',
    nudged.map((i, idx) => ({
      id: i.id,
      before: { x: i.x, y: i.y },
      after: { x: i.x + (idx === 0 ? -40 : 40), y: i.y - 30 },
    })),
  );
  commitRotate(
    state,
    'west',
    moved.slice(0, 1).map((i) => ({ id: i.id, before: i.rotation, after: 3.5 })),
  );

  // 2) East wall still gets changes after the move: caption updated, arrow moved.
  const caption = east.items.find((i) => i.id === 'e-caption')!;
  commitItemEdit(state, 'east', caption.id, { text: '第十届 · 主会场（东侧入口）', fontSize: 140 }, 'edit-text', '修改东墙副标题');
  const eArrow = east.items.find((i) => i.id === 'e-a1')!;
  commitMove(state, 'east', [{ id: eArrow.id, before: { x: eArrow.x, y: eArrow.y }, after: { x: eArrow.x + 90, y: eArrow.y } }]);

  // 3) Copy the moved group back to the east wall as an independent copy.
  copySelectionToBoard(state, 'west', 'east', titleIds(west, 'g-east-title'));
  const copies = east.items.filter((i) => i.groupId && state.groups.find((g) => g.id === i.groupId)?.origin);
  // Put the copies on the east wall's upper band, above the original headline.
  commitMove(
    state,
    'east',
    copies.map((i) => ({ id: i.id, before: { x: i.x, y: i.y }, after: { x: i.x, y: 720 } })),
  );

  // 4) Both ends keep evolving: west rotates another letter, east recolours one.
  const wItem = state.boards.find((b) => b.id === 'west')!.items.find((i) => i.groupId === 'g-east-title')!;
  commitRotate(state, 'west', [{ id: wItem.id, before: normalizeAngle(3.5), after: -4 }]);
  const eCopy = state.boards.find((b) => b.id === 'east')!.items.find((i) => i.groupId && state.groups.some((g) => g.id === i.groupId && g.origin))!;
  commitItemEdit(state, 'east', eCopy.id, { color: '#a05a2c' }, 'style', '修改东墙副本颜色');

  state.activeBoardId = 'east';
  return state;
}

export const SCENARIOS: Scenario[] = [
  { id: 'clean', name: '内置排法 A · 标准两墙', description: '两墙各有一组横题字和箭头，历史从零开始', build: buildClean },
  {
    id: 'cross-board',
    name: '内置排法 B · 跨板参考例',
    description: '东墙整组搬到西墙后，两墙又各自改过，并复制回东墙一份独立副本',
    build: buildCrossBoard,
  },
];

export function buildScenario(id: string): EngineState {
  const scenario = SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
  return scenario.build();
}

export const DEFAULT_SCENARIO_ID = 'clean';
