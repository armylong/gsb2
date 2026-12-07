import {
  ALL_CELLS,
  LANE_CELLS,
  isBeltCell,
  routeOfTag,
  type BagRecord,
  type CellId,
  type DoorState,
  type ExitId,
  type Frame,
  type JamChain,
  type Lane,
  type RunResult,
  type Spec,
  type StepEvent,
} from './types';

interface BagMeta {
  id: string;
  tag: number;
  lane: Lane;
  route: ExitId;
  scheduledStep: number;
  insertedStep: number | null;
  exitArrivalStep: number | null;
  departedStep: number | null;
  entryQueueSteps: number;
  beltStopSteps: number;
  exitWaitSteps: number;
  beltMoveSteps: number;
}

interface SimState {
  spec: Spec;
  cells: Record<CellId, string | null>;
  queues: Record<Lane, string[]>;
  bagMeta: Map<string, BagMeta>;
  nextSide: Lane;
  lastSide: Lane | null;
  mergesThisStep: string | null;
  step: number;
}

function emptyCells(): Record<CellId, string | null> {
  const cells = {} as Record<CellId, string | null>;
  for (const c of ALL_CELLS) cells[c] = null;
  return cells;
}

function closureText(spec: Spec, exit: ExitId, step: number): DoorState {
  const active = spec.closures.filter(
    (c) => c.exit === exit && step >= c.fromStep && step <= c.toStep,
  );
  return {
    open: active.length === 0,
    closureIds: active.map((c) => c.id),
    text: active.length
      ? `${exit} 临时封闭（第 ${active.map((c) => `${c.fromStep}~${c.toStep}`).join('、')} 步）`
      : `${exit} 畅通`,
    openStepHint: active.length
      ? Math.max(...active.map((c) => c.toStep)) + 1
      : null,
  };
}

function eventFor(
  bag: BagMeta,
  action: StepEvent['action'],
  from: CellId | null,
  to: CellId | null,
): StepEvent {
  return {
    bagId: bag.id,
    tag: bag.tag,
    lane: bag.lane,
    route: bag.route,
    action,
    from,
    to,
    cell: action === 'moved' ? to : to ?? from,
  };
}

/** 一步的固定处理顺序：先下游、后上游，保证同一步送到的不会再被送走。 */
const PROCESS_ORDER: CellId[] = [
  'S',
  'M2',
  'M1',
  'M0',
  'A3',
  'B3',
  'A2',
  'B2',
  'A1',
  'B1',
  'A0',
  'B0',
];

function processStep(
  state: SimState,
  step: number,
  events: StepEvent[],
  departed: string[],
): void {
  state.step = step;

  const doors: Record<ExitId, DoorState> = {
    E0: closureText(state.spec, 'E0', step),
    E1: closureText(state.spec, 'E1', step),
  };

  const bagAt = (cell: CellId): BagMeta | null => {
    const id = state.cells[cell];
    return id ? state.bagMeta.get(id) ?? null : null;
  };
  const tagText = (cell: CellId): string => {
    const bag = bagAt(cell);
    return bag ? `${bag.tag} 号牌` : '前车';
  };
  const canEnter = (cell: CellId): boolean => state.cells[cell] === null;

  const move = (from: CellId, to: CellId, bag: BagMeta, reason: string): void => {
    state.cells[from] = null;
    state.cells[to] = bag.id;
    if (isBeltCell(to)) bag.beltMoveSteps += 1;
    const ev = eventFor(bag, 'moved', from, to);
    ev.reason = reason;
    events.push(ev);
  };

  const stop = (
    bag: BagMeta,
    cell: CellId,
    reasonCode: NonNullable<StepEvent['reasonCode']>,
    reason: string,
    blockedBy?: string,
  ): void => {
    const ev = eventFor(bag, 'stopped', cell, cell);
    ev.reasonCode = reasonCode;
    ev.reason = reason;
    ev.cell = cell;
    if (blockedBy) ev.blockedBy = blockedBy;
    events.push(ev);
    if (cell === 'S') bag.exitWaitSteps += 1;
    else bag.beltStopSteps += 1;
  };

  // 1) 分拣口 S → 出口（按牌号固定路由）。门关着就不能进入。
  const sBag = bagAt('S');
  if (sBag) {
    const exitCell: ExitId = sBag.route;
    if (doors[exitCell].open) {
      state.cells.S = null;
      sBag.exitArrivalStep = step;
      sBag.departedStep = step;
      const moveEv = eventFor(sBag, 'moved', 'S', exitCell);
      moveEv.reason = `牌号 ${sBag.tag} 按牌号走 ${exitCell}，本步离场`;
      events.push(moveEv);
      const depEv = eventFor(sBag, 'departed', exitCell, null);
      depEv.cell = exitCell;
      depEv.reason = `到达 ${exitCell} 并离场`;
      events.push(depEv);
      departed.push(sBag.id);
      state.cells[exitCell] = null;
    } else {
      stop(
        sBag,
        'S',
        'exit-closed',
        `${exitCell} 封闭，${sBag.tag} 号牌卡在分拣口，无法离场（${doors[exitCell].text}）`,
      );
    }
  }

  // 2) 主干 M2 → S, M1 → M2, M0 → M1（下游先行）
  for (const [from, to] of [
    ['M2', 'S'],
    ['M1', 'M2'],
    ['M0', 'M1'],
  ] as Array<[CellId, CellId]>) {
    const bag = bagAt(from);
    if (!bag) continue;
    if (canEnter(to)) {
      move(from, to, bag, `进入 ${to}`);
    } else {
      const blocker = bagAt(to);
      stop(
        bag,
        from,
        'cell-occupied',
        `${to} 被 ${tagText(to)} 占用，${bag.tag} 号牌停在 ${from}`,
        blocker?.id,
      );
    }
  }

  // 3) 汇合口：A3 / B3 → M0，一步只放一件。
  const a3 = bagAt('A3');
  const b3 = bagAt('B3');
  const mergeFree = canEnter('M0');
  if (a3 || b3) {
    let winner: Lane | null = null;
    if (mergeFree) {
      if (a3 && b3) {
        winner = state.spec.mode === 'fixed' ? 'A' : state.nextSide;
      } else {
        winner = a3 ? 'A' : 'B';
      }
    }

    if (winner) {
      const winnerBag = winner === 'A' ? a3! : b3!;
      const from: CellId = winner === 'A' ? 'A3' : 'B3';
      const bothPresent = Boolean(a3 && b3);
      const modeText =
        state.spec.mode === 'fixed'
          ? '固定优先：A 侧优先'
          : `轮流：本步轮到 ${winner} 侧`;
      move(from, 'M0', winnerBag, `汇合：${modeText}，${winnerBag.tag} 号牌进入 M0`);
      state.lastSide = winner;
      state.mergesThisStep = winnerBag.id;
      if (state.spec.mode === 'alternate') {
        // 空闲的一侧不保留机会：两侧都有货时把优先权交给另一侧；
        // 只有一侧有货时，优先权留在真正并过去的一侧，不空置给缺席方。
        state.nextSide = bothPresent ? (winner === 'A' ? 'B' : 'A') : winner;
      }
      const loserBag = winner === 'A' ? b3 : a3;
      if (loserBag) {
        const loserSide = winner === 'A' ? 'B' : 'A';
        const loserCell: CellId = winner === 'A' ? 'B3' : 'A3';
        stop(
          loserBag,
          loserCell,
          'merge-turn',
          state.spec.mode === 'fixed'
            ? `固定优先：A 侧 ${winnerBag.tag} 号牌先过，${loserSide} 侧 ${loserBag.tag} 号牌停在 ${loserCell}`
            : `轮流：本步轮到 ${winner} 侧（${winnerBag.tag} 号牌），${loserSide} 侧 ${loserBag.tag} 号牌停在 ${loserCell} 等下一轮`,
          winnerBag.id,
        );
      }
    } else {
      const blocker = bagAt('M0');
      const reason = `汇合口一次只过一件：M0 尚有 ${tagText('M0')}，本步谁都不能并`;
      if (a3) stop(a3, 'A3', 'merge-occupied', reason, blocker?.id);
      if (b3) stop(b3, 'B3', 'merge-occupied', reason, blocker?.id);
    }
  }

  // 4) 两条支路剩余格：A2→A3, B2→B3, A1→A2, B1→B2, A0→A1, B0→B1
  for (const [from, to] of [
    ['A2', 'A3'],
    ['B2', 'B3'],
    ['A1', 'A2'],
    ['B1', 'B2'],
    ['A0', 'A1'],
    ['B0', 'B1'],
  ] as Array<[CellId, CellId]>) {
    const bag = bagAt(from);
    if (!bag) continue;
    if (canEnter(to)) {
      move(from, to, bag, `进入 ${to}`);
    } else {
      const blocker = bagAt(to);
      stop(
        bag,
        from,
        'cell-occupied',
        `${to} 被 ${tagText(to)} 占用，${bag.tag} 号牌停在 ${from}`,
        blocker?.id,
      );
    }
  }

  // 5) 本步投放 + 入口排队：入口格被占时保留先后顺序。
  const arrivals = state.spec.deliveries
    .filter((d) => d.step === step)
    .slice()
    .sort((a, b) => a.tag - b.tag);
  for (const d of arrivals) {
    if (!state.bagMeta.has(d.id)) {
      state.bagMeta.set(d.id, {
        id: d.id,
        tag: d.tag,
        lane: d.lane,
        route: routeOfTag(d.tag),
        scheduledStep: d.step,
        insertedStep: null,
        exitArrivalStep: null,
        departedStep: null,
        entryQueueSteps: 0,
        beltStopSteps: 0,
        exitWaitSteps: 0,
        beltMoveSteps: 0,
      });
    }
    state.queues[d.lane].push(d.id);
  }
  for (const lane of ['A', 'B'] as Lane[]) {
    const entry = LANE_CELLS[lane][0];
    if (state.queues[lane].length > 0 && canEnter(entry)) {
      const id = state.queues[lane].shift()!;
      const bag = state.bagMeta.get(id)!;
      state.cells[entry] = id;
      bag.insertedStep = step;
      const ev = eventFor(bag, 'inserted', null, entry);
      ev.cell = entry;
      ev.reason =
        bag.scheduledStep === step
          ? `第 ${step} 步同刻投放，进入入口格 ${entry}`
          : `入口格空出，按等待顺序由队列进入 ${entry}（原定第 ${bag.scheduledStep} 步投放）`;
      events.push(ev);
    }
    state.queues[lane].forEach((id, index) => {
      const bag = state.bagMeta.get(id)!;
      const ev = eventFor(bag, 'waiting', null, null);
      ev.cell = null;
      ev.reasonCode = 'entry-queue';
      ev.reason = `入口格 ${entry} 被占，在入口等待（队列第 ${index + 1} 位）`;
      events.push(ev);
      bag.entryQueueSteps += 1;
    });
  }
}

function computeJams(state: SimState, events: StepEvent[]): JamChain[] {
  const stopped = events.filter((e) => e.action === 'stopped');
  const roots = stopped.filter((e) => e.reasonCode === 'exit-closed');
  const chains: JamChain[] = [];

  for (const root of roots) {
    const members = new Set<string>([root.bagId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const e of stopped) {
        if (members.has(e.bagId)) continue;
        if (e.blockedBy && members.has(e.blockedBy)) {
          members.add(e.bagId);
          grew = true;
        }
      }
    }

    // 只列出此刻仍占着格子的行李，按下游→上游排列。
    const path: Array<{ bagId: string; cell: CellId }> = [];
    for (const cell of PROCESS_ORDER) {
      const id = state.cells[cell];
      if (id && members.has(id)) path.push({ bagId: id, cell });
    }

    const byLane: Record<Lane, CellId[]> = { A: [], B: [] };
    const trunk: CellId[] = [];
    for (const link of path) {
      if (link.cell.startsWith('A')) byLane.A.push(link.cell);
      else if (link.cell.startsWith('B')) byLane.B.push(link.cell);
      else trunk.push(link.cell);
    }
    const rootBag = state.bagMeta.get(root.bagId)!;
    const reachA = byLane.A.length ? LANE_CELLS.A.find((c) => byLane.A.includes(c))! : null;
    const reachB = byLane.B.length ? LANE_CELLS.B.find((c) => byLane.B.includes(c))! : null;
    const lag = [
      reachA ? `A 侧堵到 ${reachA}（${byLane.A.length} 件）` : null,
      reachB ? `B 侧堵到 ${reachB}（${byLane.B.length} 件）` : null,
    ].filter(Boolean);
    const rootText =
      `第 ${state.step} 步：${root.reason}。` +
      `${trunk.length ? `主干/分拣 ${trunk.length} 件被顶住` : '主干暂无被顶住'}` +
      (lag.length ? `；堵塞传到 ${lag.join('，')}` : '；未传到支路');

    const lane: Lane = reachA ? 'A' : reachB ? 'B' : 'A';
    chains.push({
      lane,
      path,
      rootBagId: root.bagId,
      rootExit: rootBag.route,
      rootText,
      reachA,
      reachB,
    });
  }

  return chains;
}

function frameSignature(frames: Frame[]): string {
  const text = JSON.stringify(
    frames.map((f) => ({
      s: f.step,
      m: [f.merge.nextSide, f.merge.lastSide, f.merge.mergesThisStep],
      d: [f.doors.E0.open, f.doors.E1.open],
      c: ALL_CELLS.map((c) => f.cells[c] ?? ''),
      q: [f.queues.A, f.queues.B],
      e: f.events.map((e) => `${e.bagId}|${e.action}|${e.cell ?? ''}|${e.reasonCode ?? ''}`),
      j: f.jams.map((j) => j.rootText + '|' + j.path.map((p) => p.cell + p.bagId).join(',')),
      dep: f.departedThisStep,
    })),
  );
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv-${(h >>> 0).toString(16).padStart(8, '0')}-${frames.length}`;
}

export function simulate(spec: Spec): RunResult {
  const state: SimState = {
    spec,
    cells: emptyCells(),
    queues: { A: [], B: [] },
    bagMeta: new Map(),
    nextSide: spec.initialNextSide ?? 'A',
    lastSide: null,
    mergesThisStep: null,
    step: 0,
  };

  const frames: Frame[] = [];
  const doorsAt = (step: number): Record<ExitId, DoorState> => ({
    E0: closureText(spec, 'E0', step),
    E1: closureText(spec, 'E1', step),
  });

  const pushFrame = (step: number, events: StepEvent[], departed: string[]): void => {
    frames.push({
      step,
      cells: { ...state.cells },
      queues: { A: [...state.queues.A], B: [...state.queues.B] },
      merge: {
        mode: spec.mode,
        nextSide: state.nextSide,
        lastSide: state.lastSide,
        mergesThisStep: state.mergesThisStep,
      },
      doors: doorsAt(step),
      events,
      jams: computeJams(state, events),
      departedThisStep: departed,
    });
  };

  pushFrame(0, [], []);

  for (let step = 1; step <= spec.horizon; step += 1) {
    const events: StepEvent[] = [];
    const departed: string[] = [];
    state.mergesThisStep = null;
    processStep(state, step, events, departed);
    pushFrame(step, events, departed);
  }

  const bags: BagRecord[] = [];
  for (const m of state.bagMeta.values()) {
    const endStep = m.departedStep ?? spec.horizon;
    const totalSteps = m.insertedStep === null ? 0 : endStep - m.insertedStep;
    bags.push({
      id: m.id,
      tag: m.tag,
      lane: m.lane,
      route: m.route,
      scheduledStep: m.scheduledStep,
      insertedStep: m.insertedStep,
      exitArrivalStep: m.exitArrivalStep,
      departedStep: m.departedStep,
      entryQueueSteps: m.entryQueueSteps,
      beltStopSteps: m.beltStopSteps,
      exitWaitSteps: m.exitWaitSteps,
      beltMoveSteps: m.beltMoveSteps,
      totalSteps,
      finished: m.departedStep !== null,
    });
  }
  bags.sort((a, b) => a.tag - b.tag);

  return { spec, frames, bags, signature: frameSignature(frames) };
}

export function framesEqual(a: Frame, b: Frame): boolean {
  return frameSignature([a]) === frameSignature([b]);
}

export function prefixMatches(reference: RunResult, candidate: RunResult, step: number): boolean {
  if (reference.frames.length <= step || candidate.frames.length <= step) return false;
  for (let i = 0; i <= step; i += 1) {
    if (!framesEqual(reference.frames[i], candidate.frames[i])) return false;
  }
  return true;
}

export function prefixSignature(run: RunResult, step: number): string {
  return frameSignature(run.frames.slice(0, step + 1));
}

export const CELL_LABELS: Record<CellId, string> = {
  A0: 'A 入口',
  A1: 'A-1',
  A2: 'A-2',
  A3: 'A 汇合前',
  B0: 'B 入口',
  B1: 'B-1',
  B2: 'B-2',
  B3: 'B 汇合前',
  M0: '汇合格',
  M1: '主干-1',
  M2: '主干-2',
  S: '分拣口',
  E0: '出口 E0',
  E1: '出口 E1',
};

