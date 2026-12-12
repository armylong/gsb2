// 应用协调器：选点生命周期、请求代次、固定快照、审计计时。
// 关键不变量：
//  1) 选点只投影到当前测线 —— 交叉点附近不会被另一测线更近的点替换；
//  2) 一次选点的平面图/断面/读数栏使用同一个点号与同一个生效版本；
//  3) 固定视图的版本表与实时改正单完全隔离；
//  4) 换代后到达的迟到响应一律丢弃并计数，绝不渲染到当前选择。
import type { AuditSample, ChunkData, NoticeRecord, PinnedSnapshot, Selection, ViewMode } from '../types';
import { DataStore } from './dataStore';
import { Emitter } from './emitter';
import { projectToPolyline } from './geometry';
import { decodeHash, encodePinned, encodeSelection } from './hash';

const AUDIT_LIMIT = 2000;

export interface ResolvedPoint {
  selection: Selection;
  pointId: number;
  s: number;
  x: number;
  y: number;
  rawDepth: number | null; // 缺测且无缓存时为 null
  effectiveVersion: number; // 0 = 缺测
  effectiveDepth: number | null;
  correctionOffset: number;
  segmentAvailable: boolean;
  chunk: ChunkData | null; // 命中切片（已加载）
  cold: boolean; // 本次选点是否等待了切片网络
  gen: number;
}

export class Coordinator {
  readonly store = new DataStore();
  mode: ViewMode = 'live';
  selection: Selection = { line: 0, voyage: 0, index: 0 };
  pinned: PinnedSnapshot | null = null;
  gen = 0;
  audit: AuditSample[] = [];

  /** 选点请求开始（审计 t0） */
  readonly requestEvents = new Emitter<{ reqId: number; selection: Selection; source: string }>();
  /** 三视图全部同步完成 */
  readonly syncEvents = new Emitter<{ reqId: number; point: ResolvedPoint; latencyMs: number }>();
  /** 改正单应用（实时模式下触发重绘） */
  readonly noticeEvents = new Emitter<NoticeRecord>();
  /** 模式/航次/测线切换 */
  readonly viewEvents = new Emitter<void>();

  private reqSeq = 0;
  private pending = new Map<number, { t0: number; source: string; selection: Selection }>();

  async init(): Promise<void> {
    const hashState = decodeHash();
    if (hashState) {
      this.mode = hashState.mode;
      this.selection = hashState.selection;
      this.pinned = hashState.pinned;
    }
    await this.store.load(this.pinned);
    this.clampSelection();
    this.store.startNoticePump((n) => {
      this.noticeEvents.emit(n);
    });
  }

  private clampSelection(): void {
    const p = this.store.p;
    this.selection.line = Math.max(0, Math.min(p.lineCount - 1, this.selection.line));
    this.selection.voyage = Math.max(0, Math.min(p.voyageCount - 1, this.selection.voyage));
    this.selection.index = Math.max(0, Math.min(p.pointsPerLine - 1, this.selection.index));
  }

  // ---- 选点入口 ----
  /** 平面图点击：只投影到当前测线；距离过远时返回 null（不自动跳线） */
  pickOnCurrentLine(x: number, y: number, toleranceM: number): number | null {
    const line = this.store.manifest.lines[this.selection.line];
    const proj = projectToPolyline(line.vertices, this.store.cum[this.selection.line], x, y);
    if (proj.dist > toleranceM) return null;
    const idx = Math.round(proj.s / this.store.p.spacingM);
    return Math.max(0, Math.min(this.store.p.pointsPerLine - 1, idx));
  }

  /** 开始一次选点：换代、发事件、记录 t0；返回 reqId */
  requestSelection(selection: Selection, source: string): number {
    this.selection = { ...selection };
    this.clampSelection();
    this.gen = this.store.newGeneration();
    this.store.abortInflight();
    const reqId = ++this.reqSeq;
    this.pending.set(reqId, { t0: performance.now(), source, selection: { ...this.selection } });
    this.requestEvents.emit({ reqId, selection: { ...this.selection }, source });
    this.writeHash();
    return reqId;
  }

  /** 改正单触发的刷新：不换代、不中止在途请求，仅新增一条审计生命周期 */
  beginRefresh(source: string): number {
    const reqId = ++this.reqSeq;
    this.pending.set(reqId, {
      t0: performance.now(),
      source,
      selection: { ...this.selection },
    });
    return reqId;
  }

  /** 视图加载完切片后调用：解析点并结算审计；代次不符返回 null */
  resolve(reqId: number, chunk: ChunkData | null, cold: boolean): ResolvedPoint | null {
    const meta = this.pending.get(reqId);
    if (!meta) return null;
    const sel = meta.selection;
    let point: ResolvedPoint;
    if (chunk) {
      const i = sel.index - chunk.chunk * this.store.p.chunkPoints;
      const rawDepth = chunk.depths[i];
      const version = this.store.effectiveVersionAt(sel.line, sel.index, sel.voyage);
      const seg = Math.floor(sel.index / this.store.p.segPoints);
      const offset =
        version === 0
          ? 0
          : this.store.corrections[sel.line][this.store.offsetIndex(seg, version, sel.voyage)];
      point = {
        selection: { ...sel },
        pointId: chunk.ids[i],
        s: chunk.ss[i],
        x: chunk.xs[i],
        y: chunk.ys[i],
        rawDepth,
        effectiveVersion: version,
        effectiveDepth: version === 0 ? null : rawDepth + offset,
        correctionOffset: offset,
        segmentAvailable: version !== 0,
        chunk,
        cold,
        gen: this.gen,
      };
    } else {
      // 缺测段：几何仍可从线位推算，深度/版本为空，明确标出缺口
      const s = sel.index * this.store.p.spacingM;
      const [x, y] = this.pointXY(sel.line, s);
      point = {
        selection: { ...sel },
        pointId: this.computePointId(sel),
        s,
        x,
        y,
        rawDepth: null,
        effectiveVersion: 0,
        effectiveDepth: null,
        correctionOffset: 0,
        segmentAvailable: false,
        chunk: null,
        cold,
        gen: this.gen,
      };
    }
    this.recordAudit(reqId, point, cold);
    this.syncEvents.emit({ reqId, point, latencyMs: this.audit[this.audit.length - 1].latencyMs });
    return point;
  }

  private recordAudit(reqId: number, point: ResolvedPoint, cold: boolean): void {
    const meta = this.pending.get(reqId)!;
    const sample: AuditSample = {
      reqId,
      t0: meta.t0,
      latencyMs: performance.now() - meta.t0,
      cold,
      source: meta.source,
      mode: this.mode,
      line: point.selection.line,
      voyage: point.selection.voyage,
      index: point.selection.index,
      pointId: point.pointId,
      s: point.s,
      x: point.x,
      y: point.y,
      rawDepth: point.rawDepth,
      effectiveVersion: point.effectiveVersion === 0 ? null : point.effectiveVersion,
      correctionOffset: point.correctionOffset,
      effectiveDepth: point.effectiveDepth,
      segmentAvailable: point.segmentAvailable,
      staleDropped: this.store.staleDropped,
      chunksLoaded: this.store.chunksLoaded,
      bytesLoaded: this.store.bytesLoaded,
    };
    this.audit.push(sample);
    if (this.audit.length > AUDIT_LIMIT) this.audit.shift();
    this.pending.delete(reqId);
  }

  pointXY(line: number, s: number): [number, number] {
    const info = this.store.manifest.lines[line];
    const cum = this.store.cum[line];
    const verts = info.vertices;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const segLen = cum[i] - cum[i - 1];
    const t = segLen === 0 ? 0 : (s - cum[i - 1]) / segLen;
    return [
      verts[i - 1][0] + (verts[i][0] - verts[i - 1][0]) * t,
      verts[i - 1][1] + (verts[i][1] - verts[i - 1][1]) * t,
    ];
  }

  computePointId(sel: Selection): number {
    return sel.line * 500_000 + sel.voyage * this.store.p.pointsPerLine + sel.index;
  }

  // ---- 模式切换 ----
  switchLine(line: number): void {
    if (line === this.selection.line) return;
    this.selection = { ...this.selection, line, index: 0 };
    this.viewEvents.emit();
    this.requestSelection(this.selection, 'switch-line');
  }

  switchVoyage(voyage: number): void {
    if (voyage === this.selection.voyage) return;
    this.selection = { ...this.selection, voyage };
    this.viewEvents.emit();
    this.requestSelection(this.selection, 'switch-voyage');
  }

  /** 固化当前视图：记录每线全量版本表，生成冷开复核链接 */
  pinCurrent(): string {
    const versionsB64 = this.store.liveVersion.map((arr, line) => {
      const snap = new Uint8Array(arr);
      // 缺测区段在快照里编码为 0：固定视图必须永远把它显示为缺口
      for (let seg = 0; seg < this.store.p.segPerLine; seg++) {
        if (!this.store.available[line][seg]) {
          for (let ver = 0; ver <= this.store.p.maxCorrectionVersion; ver++) {
            for (let voy = 0; voy < this.store.p.voyageCount; voy++) {
              snap[this.store.offsetIndex(seg, ver, voy)] = 0;
            }
          }
        }
      }
      let bin = '';
      for (let i = 0; i < snap.length; i++) bin += String.fromCharCode(snap[i]);
      return btoa(bin);
    });
    this.pinned = {
      pinnedAt: Date.now(),
      noticeCount: this.store.notices.length,
      versionsB64,
    };
    this.mode = 'pinned';
    this.store.pinnedSnapshot = this.pinned;
    this.store.pinnedVersions = this.pinned.versionsB64.map((b64) =>
      Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
    );
    this.viewEvents.emit();
    this.requestSelection(this.selection, 'pin');
    this.writeHash();
    return location.href;
  }

  /** 回到实时最新视图（固定链接里用“返回最新”） */
  unpin(): void {
    if (this.mode === 'live') return;
    this.mode = 'live';
    this.pinned = null;
    this.store.pinnedSnapshot = null;
    this.store.pinnedVersions = null;
    this.viewEvents.emit();
    this.requestSelection(this.selection, 'unpin');
  }

  private writeHash(): void {
    history.replaceState(
      null,
      '',
      this.mode === 'pinned' && this.pinned
        ? encodePinned(this.selection, this.pinned)
        : encodeSelection(this.selection),
    );
  }

  get isPinned(): boolean {
    return this.mode === 'pinned';
  }

  /** 压测分段用：清空审计样本，保留 t0 起算能力 */
  clearAudit(): void {
    this.audit = [];
  }
}
