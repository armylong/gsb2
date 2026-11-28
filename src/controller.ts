import {
  type Board,
  type CheckResult,
  type GameState,
  type Move,
  applyMove,
  checkRotate,
  checkSlide,
  cloneState,
  initialState,
  isGoal,
  legalMoves,
  solve,
} from './engine';
import type { PuzzleDef } from './engine';
import type { DisplayState } from './renderer';
import { Renderer } from './renderer';

const DRAG_THRESHOLD = 7;
const SNAP_FRAC = 0.5;

interface DragSession {
  trayId: string;
  startX: number;
  startY: number;
  pointerId: number;
  visualOffset: number;
  candidate: number;
  check: CheckResult;
  moved: boolean;
}

export interface ControllerCallbacks {
  onStatus: (text: string, tone: 'info' | 'ok' | 'warn' | 'error') => void;
  onHistory: (canUndo: boolean) => void;
  onGoal: (done: boolean) => void;
}

export class Controller {
  private canvas: HTMLCanvasElement;
  private renderer: Renderer;
  private board: Board;
  private puzzle: PuzzleDef;
  private state: GameState;
  private display: DisplayState;
  private history: GameState[] = [];
  private drag: DragSession | null = null;
  private selectedTray: string | null = null;
  private flashCupIds = new Set<string>();
  private flashHoleIds = new Set<string>();
  private flashTimer: number | null = null;
  private hintMove: Move | null = null;
  private raf = 0;
  private cb: ControllerCallbacks;

  constructor(canvas: HTMLCanvasElement, puzzle: PuzzleDef, cb: ControllerCallbacks) {
    this.canvas = canvas;
    this.puzzle = puzzle;
    this.board = {
      puzzle,
      holeById: new Map(puzzle.holes.map((h) => [h.id, h])),
      trayById: new Map(puzzle.trays.map((t) => [t.id, t])),
      cupById: new Map(puzzle.cups.map((c) => [c.id, c])),
    };
    this.state = initialState(puzzle);
    this.display = this.stateToDisplay(this.state);
    this.renderer = new Renderer(canvas, this.board);
    this.renderer.mount();
    this.cb = cb;
    this.loop();
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('keydown', this.onKeyDown);
    this.cb.onHistory(false);
    this.cb.onGoal(false);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    window.removeEventListener('keydown', this.onKeyDown);
    if (this.flashTimer != null) window.clearTimeout(this.flashTimer);
  }

  private stateToDisplay(s: GameState): DisplayState {
    return {
      offsets: { ...s.offsets },
      orientT: Object.fromEntries(this.puzzle.cups.map((c) => [c.id, s.orients[c.id] === 'cross' ? 1 : 0])),
    };
  }

  private loop = (): void => {
    // 逻辑值向显示值缓动;拖拽中 offset 由指针直接驱动,跳过缓动
    for (const t of this.puzzle.trays) {
      if (this.drag && this.drag.trayId === t.id) continue;
      const target = this.state.offsets[t.id];
      const cur = this.display.offsets[t.id];
      this.display.offsets[t.id] = cur + (target - cur) * 0.28;
      if (Math.abs(this.display.offsets[t.id] - target) < 0.002) this.display.offsets[t.id] = target;
    }
    for (const c of this.puzzle.cups) {
      if (this.drag) continue;
      const target = this.state.orients[c.id] === 'cross' ? 1 : 0;
      const cur = this.display.orientT[c.id];
      this.display.orientT[c.id] = cur + (target - cur) * 0.3;
      if (Math.abs(this.display.orientT[c.id] - target) < 0.002) this.display.orientT[c.id] = target;
    }
    this.renderer.draw(this.state, this.display, {
      selectedTray: this.selectedTray,
      drag: this.drag
        ? { trayId: this.drag.trayId, candidate: this.drag.candidate, valid: this.drag.check.ok, reason: this.drag.check.reason }
        : null,
      flashCupIds: this.flashCupIds,
      flashHoleIds: this.flashHoleIds,
      hintMove: this.hintMove,
      tick: performance.now(),
    });
    this.raf = requestAnimationFrame(this.loop);
  };

  private pointerPos(e: PointerEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.hintMove = null;
    const { x, y } = this.pointerPos(e);
    const trayId = this.renderer.hitTestTray(x, y, this.display);
    if (!trayId) {
      this.selectedTray = null;
      return;
    }
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = {
      trayId,
      startX: x,
      startY: y,
      pointerId: e.pointerId,
      visualOffset: this.state.offsets[trayId],
      candidate: this.state.offsets[trayId],
      check: { ok: true },
      moved: false,
    };
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.drag || e.pointerId !== this.drag.pointerId) {
      if (!this.drag) this.updateHover(e);
      return;
    }
    const { x, y } = this.pointerPos(e);
    const tray = this.board.trayById.get(this.drag.trayId)!;
    const dx = x - this.drag.startX;
    const dy = y - this.drag.startY;
    if (!this.drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    this.drag.moved = true;
    const base = this.state.offsets[tray.id];
    const delta = tray.dir === 'h' ? dx / 92 : dy / 92;
    const max = tray.maxOffset;
    this.drag.visualOffset = Math.max(0, Math.min(max, base + delta));
    const raw = base + delta;
    const candidate = Math.max(0, Math.min(max, Math.round(raw)));
    this.drag.candidate = candidate;
    if (candidate === base) {
      this.drag.check = { ok: true };
    } else {
      this.drag.check = checkSlide(this.board, this.state, tray.id, candidate);
    }
    this.display.offsets[tray.id] = this.drag.visualOffset;
  };

  private updateHover(e: PointerEvent): void {
    const { x, y } = this.pointerPos(e);
    const cupId = this.renderer.hitTestCup(x, y, this.display);
    const trayId = this.renderer.hitTestTray(x, y, this.display);
    this.canvas.style.cursor = cupId ? 'pointer' : trayId ? 'grab' : 'default';
  }

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    const drag = this.drag;
    this.drag = null;
    const tray = this.board.trayById.get(drag.trayId)!;
    if (!drag.moved) {
      // 点击:优先处理长杯转向,其次查看托盘拦截情况
      const { x, y } = this.pointerPos(e);
      const cupId = this.renderer.hitTestCup(x, y, this.display);
      if (cupId) {
        this.tryRotate(cupId);
        return;
      }
      this.inspectTray(drag.trayId);
      return;
    }
    const base = this.state.offsets[tray.id];
    // 吸附判定:指针过中线才算抽到目标格
    const target = drag.candidate;
    const snapped = Math.abs(drag.visualOffset - target) <= SNAP_FRAC && target !== base;
    if (!snapped) {
      this.display.offsets[tray.id] = base;
      this.cb.onStatus(`已取消,托盘 ${tray.label} 回到原位置`, 'info');
      return;
    }
    if (drag.check.ok) {
      this.commit({ kind: 'slide', trayId: tray.id, to: target });
      this.cb.onStatus(`${tray.label} 抽到第 ${target} 格`, 'ok');
    } else {
      this.display.offsets[tray.id] = base;
      this.flashBlockers(drag.check);
      this.cb.onStatus(drag.check.reason ?? '该抽动不合法,已回到原位置', 'error');
    }
  };

  private onPointerCancel = (e: PointerEvent): void => {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    const tray = this.board.trayById.get(this.drag.trayId)!;
    const base = this.state.offsets[tray.id];
    this.display.offsets[tray.id] = base;
    this.drag = null;
    this.cb.onStatus(`手动取消,托盘 ${tray.label} 回到原位置`, 'info');
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.drag) {
      const tray = this.board.trayById.get(this.drag.trayId)!;
      this.display.offsets[tray.id] = this.state.offsets[tray.id];
      this.drag = null;
      this.cb.onStatus(`Esc 取消,托盘 ${tray.label} 回到原位置`, 'info');
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
      e.preventDefault();
      this.undo();
    }
  };

  private tryRotate(cupId: string): void {
    const cup = this.board.cupById.get(cupId);
    if (!cup || cup.length !== 2) {
      this.cb.onStatus('单孔杯不需要转向', 'info');
      return;
    }
    const r = checkRotate(this.board, this.state, cupId);
    if (!r.ok) {
      this.flashBlockers(r);
      this.cb.onStatus(r.reason ?? '转向不合法', 'error');
      return;
    }
    this.commit({ kind: 'rotate', cupId });
    this.cb.onStatus(`长杯 ${cupId} 转向为${this.state.orients[cupId] === 'cross' ? '跨向' : '沿向'}`, 'ok');
  }

  private inspectTray(trayId: string): void {
    this.selectedTray = trayId;
    const tray = this.board.trayById.get(trayId)!;
    const cur = this.state.offsets[trayId];
    const reasons: string[] = [];
    for (const to of [...Array(tray.maxOffset + 1).keys()].filter((v) => v !== cur)) {
      const r = checkSlide(this.board, this.state, trayId, to);
      if (!r.ok) reasons.push(r.reason ?? `到第 ${to} 格被挡`);
      if (r.ok) reasons.push(`到第 ${to} 格:可以抽动`);
    }
    const blocked = reasons.filter((r) => !r.includes('可以抽动'));
    if (blocked.length > 0) {
      const r = checkSlide(this.board, this.state, trayId, cur === tray.maxOffset ? 0 : cur + 1);
      this.flashBlockers(r);
      this.cb.onStatus(`${tray.label}:${blocked.join(';')}`, 'warn');
    } else {
      this.cb.onStatus(`${tray.label}:${reasons.join(';')}`, 'info');
    }
  }

  private flashBlockers(r: CheckResult): void {
    this.flashCupIds = new Set((r.blockers ?? []).map((b) => b.cupId));
    this.flashHoleIds = new Set((r.blockers ?? []).map((b) => b.holeId));
    if (this.flashTimer != null) window.clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => {
      this.flashCupIds = new Set();
      this.flashHoleIds = new Set();
    }, 2200);
  }

  private commit(move: Move): void {
    this.history.push(cloneState(this.state));
    this.state = applyMove(this.state, move);
    this.hintMove = null;
    this.cb.onHistory(this.history.length > 0);
    const done = isGoal(this.board, this.state);
    this.cb.onGoal(done);
    if (done) this.cb.onStatus('全部杯子到达目标,本题完成!', 'ok');
  }

  undo(): void {
    const prev = this.history.pop();
    if (!prev) {
      this.cb.onStatus('没有可撤销的动作', 'info');
      return;
    }
    this.state = prev; // 完整快照:托盘位置和杯子朝向一起撤回
    this.hintMove = null;
    this.cb.onHistory(this.history.length > 0);
    this.cb.onGoal(isGoal(this.board, this.state));
    this.cb.onStatus('已撤销一步(托盘位置与杯子朝向同时撤回)', 'info');
  }

  reset(): void {
    this.state = initialState(this.puzzle);
    this.history = [];
    this.display = this.stateToDisplay(this.state);
    this.drag = null;
    this.selectedTray = null;
    this.hintMove = null;
    this.flashCupIds = new Set();
    this.flashHoleIds = new Set();
    this.cb.onHistory(false);
    this.cb.onGoal(false);
    this.cb.onStatus('已重来,回到本题初始局面', 'info');
  }

  checkLegal(): void {
    const moves = legalMoves(this.board, this.state);
    if (moves.length === 0) {
      this.cb.onStatus('当前局面没有任何合法抽动或转向(死局),请撤销或重来', 'warn');
    } else {
      const desc = moves
        .map((m) => (m.kind === 'rotate' ? `长杯 ${m.cupId} 转向` : `${this.board.trayById.get(m.trayId)!.label} → 第 ${m.to} 格`))
        .join(';');
      this.cb.onStatus(`当前有 ${moves.length} 个合法动作:${desc}`, 'info');
    }
  }

  hint(): void {
    const result = solve(this.board, this.state);
    if (result.solved && result.path.length > 0) {
      this.hintMove = result.path[0];
      const m = result.path[0];
      const text =
        m.kind === 'rotate'
          ? `提示(按当前状态):先把长杯 ${m.cupId} 转向,距目标还有 ${result.path.length} 步`
          : `提示(按当前状态):先抽动 ${this.board.trayById.get(m.trayId)!.label} 到第 ${m.to} 格,距目标还有 ${result.path.length} 步`;
      this.cb.onStatus(text, 'ok');
    } else if (result.solved) {
      this.cb.onStatus('已经是目标局面', 'ok');
    } else {
      this.cb.onStatus(result.truncated ? '搜索空间过大,未能在限制内找到提示' : '按当前状态无解,请撤销或重来', 'warn');
    }
  }
}
