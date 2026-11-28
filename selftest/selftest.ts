// 纯 Node 自测:node --experimental-strip-types selftest/selftest.ts
import {
  applyMove,
  assertOnBoard,
  checkRotate,
  checkSlide,
  cloneState,
  createBoard,
  cupHoleIds,
  initialState,
  isGoal,
  legalMoves,
  solve,
  stateKey,
  type Board,
  type GameState,
  type Move,
  type PuzzleDef,
} from '../src/engine.ts';
import { PUZZLE_1, PUZZLE_2 } from '../src/puzzles.ts';

let pass = 0;
let fail = 0;

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

/** 构造:终点位置空着、但半路会撞杯的托盘,验证完整移动范围检查 */
function midCollisionPuzzle(): PuzzleDef {
  return {
    id: 'mid',
    name: '半路碰撞',
    description: '',
    holes: [
      { id: 'h0', x: 0, y: 0 }, { id: 'h1', x: 1, y: 0 },
      { id: 'h2', x: 2, y: 0 }, { id: 'h3', x: 3, y: 0 },
      { id: 'v0', x: 1, y: -1 },
    ],
    trays: [
      { id: 'H', dir: 'h', slots: ['h0', 'h1', 'h2', 'h3'], maxOffset: 2, label: 'H' },
      { id: 'V', dir: 'v', slots: ['v0', 'h1'], maxOffset: 0, label: 'V' },
    ],
    cups: [
      { id: 'mover', color: '#f00', length: 1, homeTray: 'H', anchor: 0, orient: 'along', goalHoles: ['h2'] },
      { id: 'blocker', color: '#0f0', length: 1, homeTray: 'V', anchor: 1, orient: 'along', goalHoles: ['h1'] },
    ],
  };
}

function runMoves(board: Board, start: GameState, moves: Move[]): GameState {
  let s = start;
  for (const m of moves) {
    if (m.kind === 'slide') {
      const r = checkSlide(board, s, m.trayId, m.to);
      if (!r.ok) throw new Error(`意外非法 slide: ${r.reason}`);
    } else if (!checkRotate(board, s, m.cupId).ok) {
      throw new Error('意外非法 rotate');
    }
    s = applyMove(s, m);
    assertOnBoard(board, s);
  }
  return s;
}

console.log('题一:借空位错开长杯');
{
  const board = createBoard(PUZZLE_1);
  const s0 = initialState(PUZZLE_1);
  assertOnBoard(board, s0);
  check('初始状态所有杯子都在板上且不重叠', true);

  const initial = legalMoves(board, s0);
  console.log('    初始合法动作:', initial.map((m) => JSON.stringify(m)).join('; '));

  // 要求 3:T1 被挡,检查要能报出是哪只杯子、在哪个孔、第几步
  const blocked = checkSlide(board, s0, 'T1', 1);
  check('T1 初始抽不动', !blocked.ok);
  check('拦截者是 E(占 p13,第 1 格碰撞)',
    blocked.blockers?.some((b) => b.cupId === 'E' && b.holeId === 'p13' && b.atStep === 1) === true);

  // 长杯可以转向,但转完后 T1 依旧抽不动——死路,验证「画面没撞 ≠ 能抽动」
  const rotOk = checkRotate(board, s0, 'A');
  check('长杯 A 原地转向本身合法', rotOk.ok);
  const deadEnd = runMoves(board, s0, [{ kind: 'rotate', cupId: 'A' }]);
  check('转向后 T1 还是被 E 挡住(完整范围检查)', !checkSlide(board, deadEnd, 'T1', 1).ok);

  // 借空位:T2 抽出,同位杯 E 跟着移到 p23,p13 空出
  const rT2 = checkSlide(board, s0, 'T2', 1);
  check('T2 可抽出一格借位', rT2.ok);
  const s1 = runMoves(board, s0, [{ kind: 'slide', trayId: 'T2', to: 1 }]);
  check('抽出后 E 随托盘移到 p23', cupHoleIds(board, board.cupById.get('E')!, s1)[0] === 'p23');
  check('p13 空出后 T1 终于可抽', checkSlide(board, s1, 'T1', 1).ok);

  // 完整解局路径(借位 → 长杯右移 → 其余各杯到位)
  const path: Move[] = [
    { kind: 'slide', trayId: 'T2', to: 1 }, // E 借位到 p23(同时 F 到 p21)
    { kind: 'slide', trayId: 'T1', to: 1 }, // 长杯 A 整体右移占 p12+p13
    { kind: 'slide', trayId: 'T3', to: 1 }, // D 下移到 p31
    { kind: 'slide', trayId: 'T4', to: 1 }, // B 上移到 p10
  ];
  const solved = runMoves(board, s0, path);
  check('按预期路径走完后达成全部目标', isGoal(board, solved), stateKey(solved));

  // 要求 4:撤销必须同时撤回托盘位置和杯子朝向(含旋转)
  let s = s0;
  const history: GameState[] = [];
  const pathWithRotate: Move[] = [
    { kind: 'rotate', cupId: 'A' },
    { kind: 'slide', trayId: 'T2', to: 1 },
    { kind: 'rotate', cupId: 'A' },
  ];
  for (const m of pathWithRotate) {
    history.push(cloneState(s));
    s = applyMove(s, m);
  }
  check('混合动作后朝向确实变化', s.orients.A === 'along'); // 转两次回 along
  for (let i = history.length - 1; i >= 0; i--) s = history[i];
  check('逐步撤销后与初始状态完全一致(含朝向)', stateKey(s) === stateKey(s0));
  check('撤销快照单独保存了朝向', history[0].orients.A === 'along' && history[1].orients.A === 'cross');

  // 要求 5:提示按当前状态计算——求解器从初始局面可解,死路局面需重新规划
  const sol = solve(board, s0);
  check('BFS 从初始局面可解', sol.solved && sol.path.length > 0, `visited=${sol.visited}`);
  const solDead = solve(board, deadEnd);
  check('转向死路局面仍可解(先转回来)', solDead.solved);
  const solDone = solve(board, solved);
  check('已完成局面求解路径为空', solDone.solved && solDone.path.length === 0);
}

console.log('题二:中途死局');
{
  const board = createBoard(PUZZLE_2);
  const s0 = initialState(PUZZLE_2);
  assertOnBoard(board, s0);

  const moves = legalMoves(board, s0);
  check('不存在任何合法抽动或转向', moves.length === 0, `实际: ${JSON.stringify(moves)}`);

  for (const t of PUZZLE_2.trays) {
    const r = checkSlide(board, s0, t.id, 1);
    check(`${t.label} 抽动被拒且给出原因`, !r.ok && typeof r.reason === 'string' && r.reason.length > 0);
  }
  const rot = checkRotate(board, s0, 'G');
  check('长杯 G 转向也被挡', !rot.ok && (rot.blockers?.length ?? 0) > 0);

  const sol = solve(board, s0);
  check('求解器确认无解(提示按当前状态)', !sol.solved && !sol.truncated, `visited=${sol.visited}`);
  check('当前未达成目标', !isGoal(board, s0));
}

console.log('规则性质:完整移动范围检查(终点空 ≠ 合法)');
{
  const puzzle = midCollisionPuzzle();
  const board = createBoard(puzzle);
  const s0 = initialState(puzzle);
  // mover 单杯在 h0,blocker 在 h1;目标偏移 2 的终点是 h2(空),但偏移 1 时经过 h1
  const r = checkSlide(board, s0, 'H', 2);
  check('半路撞杯时整次抽动判失败', !r.ok);
  check('报告的碰撞步是第 1 格、杯子 blocker、孔 h1',
    r.blockers?.[0]?.atStep === 1 && r.blockers[0].cupId === 'blocker' && r.blockers[0].holeId === 'h1');
  const r1 = checkSlide(board, s0, 'H', 1);
  check('只抽一格同样失败', !r1.ok);
}

console.log(`\n结果:${pass} 通过, ${fail} 失败`);
if (fail > 0) process.exit(1);
