import type {
  BatchRun,
  ConfirmedReport,
  Frame,
  JobData,
  PointDef,
  PointState,
  ToleranceSet,
  UndoEntry,
  Verdict
} from './types';
import { judgeOne } from './engine';
import { VERDICT_LABEL } from './units';

interface Listener {
  (): void;
}

/**
 * 全局状态容器（无框架，发布/订阅）。
 *
 * 并发口径（对应需求 2、3）：
 * - 每次给测点写判定都递增该点的 verdictSeq；整批运行发起时拍下 seq 与读数快照，
 *   结果晚回来时两个快照任一不符即丢弃该条，更正后的读数与新结论不会被覆盖。
 * - 撤销只回退栈顶那一次手工改动，并立即只重判这一个测点；其他测点的判定不动。
 * - 报告确认时校验：全部条目同属一套公差，且每条判定快照与当前读数一致。
 */
export class ReviewStore {
  readonly job: JobData;
  readonly defById: ReadonlyMap<string, PointDef>;
  readonly frameById: ReadonlyMap<string, Frame>;
  states: PointState[];
  private stateById: Map<string, PointState>;
  toleranceSets: ToleranceSet[];
  activeToleranceId: string;
  private runs = new Map<string, BatchRun>();
  private undoStack: UndoEntry[] = [];
  private undoSeq = 0;
  private seq = new Map<string, number>();
  private listeners = new Set<Listener>();
  private emitScheduled = false;
  private statsCache: { pass: number; fail: number; missing: number; stale: number } | null =
    null;
  /** 已确认报告（不可变）。持久化由懒加载的 repo 模块负责。 */
  reports: ConfirmedReport[] = [];
  batchProgress = 0;
  batchRunning = false;

  constructor(data: {
    job: JobData;
    states: PointState[];
    tolerances: ToleranceSet[];
  }) {
    this.job = data.job;
    this.states = data.states;
    this.toleranceSets = data.tolerances;
    const active = data.tolerances.find((t) => t.active) ?? data.tolerances[0]!;
    this.activeToleranceId = active.id;
    this.stateById = new Map(data.states.map((s) => [s.pointId, s]));
    this.defById = new Map(data.job.points.map((d) => [d.pointId, d]));
    this.frameById = new Map(data.job.frames.map((f) => [f.frameId, f]));
    for (const s of data.states) this.seq.set(s.pointId, 0);
  }

  // ---------- 订阅 ----------
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  /**
   * 合并同一轮事件循环里的多次变更：worker 进度、连续录入、撤销可能瞬间触发多次 emit，
   * 视图层只需重渲一次。微任务调度保证语义仍是「本次操作完成后立刻反映」。
   */
  private emit(): void {
    this.statsCache = null;
    if (this.emitScheduled) return;
    this.emitScheduled = true;
    queueMicrotask(() => {
      this.emitScheduled = false;
      for (const fn of this.listeners) fn();
    });
  }

  // ---------- 查询 ----------
  getState(pointId: string): PointState {
    const s = this.stateById.get(pointId);
    if (!s) throw new Error(`未知测点 ${pointId}`);
    return s;
  }
  getDef(pointId: string): PointDef {
    return this.defById.get(pointId)!;
  }
  getTolerance(id: string): ToleranceSet | undefined {
    return this.toleranceSets.find((t) => t.id === id);
  }
  get activeTolerance(): ToleranceSet {
    return this.getTolerance(this.activeToleranceId)!;
  }
  isVoidedVerdict(s: PointState): boolean {
    if (!s.verdictToleranceId) return false;
    const t = this.getTolerance(s.verdictToleranceId);
    return !!t && !t.active;
  }
  /** 判定与当前读数不一致（被更正过）即过期；从未判定的点不算过期 */
  isStale(s: PointState): boolean {
    return (
      s.verdictToleranceId !== null &&
      s.verdictReadingSnapshot !== s.readingUm
    );
  }
  effectiveVerdict(s: PointState): Verdict {
    return this.isStale(s) ? 'stale' : s.verdict;
  }
  verdictText(s: PointState): string {
    const base = VERDICT_LABEL[this.effectiveVerdict(s)];
    if (this.isStale(s)) return base;
    if (this.isVoidedVerdict(s)) return `${base}（旧公差·已作废）`;
    return base;
  }

  getStats() {
    if (this.statsCache) return this.statsCache;
    const c = { pass: 0, fail: 0, missing: 0, stale: 0 };
    for (const s of this.states) c[this.effectiveVerdict(s)]++;
    this.statsCache = c;
    return c;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get lastUndoHint(): string | null {
    const top = this.undoStack[this.undoStack.length - 1];
    if (!top) return null;
    return top.kind === 'reading' ? '读数更正' : '手写说明';
  }

  // ---------- 手工改动 ----------
  /** 更正读数：立即按现行公差单条重判，并压入撤销栈。 */
  updateReading(pointId: string, nextUm: number | null): void {
    const s = this.getState(pointId);
    if (s.readingUm === nextUm) return;
    this.undoStack.push({
      id: ++this.undoSeq,
      pointId,
      kind: 'reading',
      beforeReadingUm: s.readingUm,
      beforeNote: s.note,
      afterReadingUm: nextUm,
      afterNote: s.note,
      at: Date.now()
    });
    if (s.correctedAt === null && s.previousReadingUm === null) {
      s.previousReadingUm = s.readingUm;
    }
    s.readingUm = nextUm;
    s.correctedAt = Date.now();
    this.rejudgePoint(s);
    this.emit();
  }

  /** 保存手写说明（只在输入法组词结束、显式提交时调用）。 */
  saveNote(pointId: string, note: string): void {
    const s = this.getState(pointId);
    if (s.note === note) return;
    this.undoStack.push({
      id: ++this.undoSeq,
      pointId,
      kind: 'note',
      beforeReadingUm: s.readingUm,
      beforeNote: s.note,
      afterReadingUm: s.readingUm,
      afterNote: note,
      at: Date.now()
    });
    s.note = note;
    this.emit();
  }

  /** 撤销：只撤栈顶那一次手工改动；其他测点刚得到的判定保留。 */
  undo(): UndoEntry | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    const s = this.getState(entry.pointId);
    if (entry.kind === 'reading') {
      s.readingUm = entry.beforeReadingUm;
      // 恢复到更正前：清掉更正痕迹（演示数据自带的更正不受影响，因为不在撤销栈里）
      if (entry.beforeReadingUm === s.previousReadingUm && s.correctedAt !== null) {
        s.previousReadingUm = null;
        s.correctedAt = null;
      }
      this.rejudgePoint(s);
    } else {
      s.note = entry.beforeNote;
    }
    this.emit();
    return entry;
  }

  private rejudgePoint(s: PointState): void {
    const def = this.getDef(s.pointId);
    const tol = this.activeTolerance;
    s.verdict = judgeOne(s.readingUm, def.nominalUm, tol, def.toleranceKey);
    s.verdictToleranceId = tol.id;
    s.batchRunId = null; // 手工即时判定不属于任何整批运行
    s.verdictReadingSnapshot = s.readingUm;
    this.seq.set(s.pointId, (this.seq.get(s.pointId) ?? 0) + 1);
  }

  // ---------- 公差版本 ----------
  voidTolerance(toleranceId: string): void {
    const t = this.getTolerance(toleranceId);
    if (!t || !t.active) return;
    t.active = false;
    t.voidedAt = Date.now();
    // 不删旧判定：按作废公差得出的结论仍可打开核对，视图层加「已作废」徽标
    this.emit();
  }

  setActiveTolerance(toleranceId: string): void {
    if (toleranceId === this.activeToleranceId) return;
    this.activeToleranceId = toleranceId;
    // 切换口径后旧判定保留但口径不同，需重新整批判定；未重判前徽标标明来源
    this.emit();
  }

  // ---------- 整批判定（worker 回来的结果走这里） ----------
  startBatchRun(toleranceId: string): BatchRun {
    const tol = this.getTolerance(toleranceId)!;
    const seqSnapshot = new Map<string, number>();
    const readingSnapshot = new Map<string, number | null>();
    for (const s of this.states) {
      seqSnapshot.set(s.pointId, this.seq.get(s.pointId) ?? 0);
      readingSnapshot.set(s.pointId, s.readingUm);
    }
    const run: BatchRun = {
      runId: `run-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      toleranceId,
      toleranceVersion: tol.version,
      startedAt: Date.now(),
      finishedAt: 0,
      readingSnapshot,
      status: 'running'
    };
    (run as BatchRun & { seqSnapshot: Map<string, number> }).seqSnapshot = seqSnapshot;
    this.runs.set(run.runId, run);
    this.batchRunning = true;
    this.batchProgress = 0;
    this.emit();
    return run;
  }

  /**
   * 应用整批结果。过期防护：
   * 1) 运行期间该读数被更正（读数快照不符）→ 丢弃该条；
   * 2) 运行期间该点已被更晚的运行/手工重判（seq 不符）→ 丢弃该条。
   */
  applyBatchResults(
    runId: string,
    items: ReadonlyArray<{ pointId: string; verdict: Verdict; readingSnapshot: number | null }>,
    progress?: number
  ): { applied: number; skipped: number } {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`未知运行 ${runId}`);
    const seqSnapshot = (
      run as BatchRun & { seqSnapshot?: Map<string, number> }
    ).seqSnapshot;
    let applied = 0;
    let skipped = 0;
    for (const item of items) {
      const s = this.stateById.get(item.pointId);
      if (!s) {
        skipped++;
        continue;
      }
      if (this.isStale(s)) {
        // 已有判定且读数已变，绝不覆盖
        skipped++;
        continue;
      }
      if (seqSnapshot && (this.seq.get(item.pointId) ?? 0) !== seqSnapshot.get(item.pointId)) {
        skipped++;
        continue;
      }
      if (s.readingUm !== item.readingSnapshot) {
        skipped++;
        continue;
      }
      s.verdict = item.verdict;
      s.verdictToleranceId = run.toleranceId;
      s.batchRunId = run.runId;
      s.verdictReadingSnapshot = item.readingSnapshot;
      this.seq.set(item.pointId, (this.seq.get(item.pointId) ?? 0) + 1);
      applied++;
    }
    if (progress !== undefined) this.batchProgress = progress;
    this.emit();
    return { applied, skipped };
  }

  finishBatchRun(runId: string): void {
    const run = this.runs.get(runId);
    if (run) {
      run.status = 'done';
      run.finishedAt = Date.now();
    }
    this.batchRunning = false;
    this.batchProgress = 1;
    this.emit();
  }

  // ---------- 报告 ----------
  /**
   * 确认报告：一个工单的已确认报告只使用一套公差；
   * 每个结果都必须与对应读数一致（快照校验），否则拒绝确认。
   */
  confirmReport(toleranceId: string): ConfirmedReport {
    const tol = this.getTolerance(toleranceId);
    if (!tol) throw new Error('公差集不存在');
    const entries: ConfirmedReport['entries'] = [];
    for (const def of this.job.points) {
      const s = this.getState(def.pointId);
      if (s.verdictToleranceId !== toleranceId) {
        throw new Error(
          `测点 ${def.pointId} 未按「${tol.label}」判定，不能并入本报告`
        );
      }
      if (s.verdictReadingSnapshot !== s.readingUm) {
        throw new Error(`测点 ${def.pointId} 的判定与当前读数不一致，请重新判定后再确认`);
      }
      const limit = tol.limits[def.toleranceKey]!;
      entries.push({
        pointId: def.pointId,
        frameId: def.frameId,
        name: def.name,
        unit: def.unit,
        readingUm: s.readingUm,
        verdict: s.verdict,
        note: s.note,
        nominalUm: def.nominalUm,
        lowerUm: limit.lowerUm,
        upperUm: limit.upperUm
      });
    }
    const summary = { pass: 0, fail: 0, missing: 0, total: entries.length };
    for (const e of entries) {
      if (e.verdict === 'pass') summary.pass++;
      else if (e.verdict === 'fail') summary.fail++;
      else summary.missing++;
    }
    const report: ConfirmedReport = {
      reportId: `RPT-${tol.version}-${Date.now()}`,
      jobId: this.job.jobId,
      toleranceId: tol.id,
      toleranceLabel: tol.label,
      toleranceVersion: tol.version,
      confirmedAt: Date.now(),
      superseded: !tol.active,
      entries,
      summary
    };
    this.reports.push(report);
    this.emit();
    return report;
  }

  /** 载入外部（如 public/reports 下）旧报告，只用于打开核对，不回写当前判定。 */
  loadExternalReport(report: ConfirmedReport): void {
    if (!this.reports.some((r) => r.reportId === report.reportId)) {
      this.reports.push(report);
      this.emit();
    }
  }
}
